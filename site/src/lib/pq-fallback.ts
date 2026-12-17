const KEY_BYTES: Record<string, number> = {
  'ml-dsa-65': 1952,
  'slh-dsa-sha2-192s': 48,
};

const SIG_BYTES: Record<string, number> = {
  'ml-dsa-65': 3309,
  'slh-dsa-sha2-192s': 16224,
};

export interface PqVerifyFallbackRequest {
  algorithm: string;
  publicKey: Uint8Array;
  signature: Uint8Array;
  message: Uint8Array;
}

let mlDsaPromise: Promise<typeof import('@noble/post-quantum/ml-dsa.js')> | undefined;
let slhDsaPromise: Promise<typeof import('@noble/post-quantum/slh-dsa.js')> | undefined;

/**
 * 浏览器端原生 WebCrypto 尚不支持后量子算法（NotSupportedError）时的纯 JS 回退验签器。
 */
export async function browserPqVerifyFallback(request: PqVerifyFallbackRequest): Promise<boolean> {
  try {
    if (!request || typeof request !== 'object') return false;
    const { algorithm, publicKey, signature, message } = request;
    if (algorithm !== 'ml-dsa-65' && algorithm !== 'slh-dsa-sha2-192s') return false;
    if (!(publicKey instanceof Uint8Array) || !(signature instanceof Uint8Array) || !(message instanceof Uint8Array)) {
      return false;
    }
    if (publicKey.byteLength !== KEY_BYTES[algorithm] || signature.byteLength !== SIG_BYTES[algorithm]) {
      return false;
    }
    const pkCopy = new Uint8Array(publicKey);
    const sigCopy = new Uint8Array(signature);
    const msgCopy = new Uint8Array(message);
    if (algorithm === 'ml-dsa-65') {
      mlDsaPromise ??= import('@noble/post-quantum/ml-dsa.js');
      const { ml_dsa65 } = await mlDsaPromise;
      return ml_dsa65.verify(sigCopy, msgCopy, pkCopy);
    }
    slhDsaPromise ??= import('@noble/post-quantum/slh-dsa.js');
    const { slh_dsa_sha2_192s } = await slhDsaPromise;
    return slh_dsa_sha2_192s.verify(sigCopy, msgCopy, pkCopy);
  } catch {
    return false;
  }
}
