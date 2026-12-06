/**
 * 复用统一 P3 核心中的吊销匹配与最高执行级别判定，避免前端与安装器双份实现。
 */
export {
  matchRevocation,
  highestExecutionTier,
} from '../../../src/installer/revocation.mjs';
