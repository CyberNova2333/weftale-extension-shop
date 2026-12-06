/**
 * 编译期协议正反例；仅含类型，不产生运行代码。
 * 不验证不可信 JSON、密码学、时间、ID/版本格式或任何运行态安全行为。
 */
import type {
  CandidateSource, Digest, InstallIntent, InstallIntentMessage, InstallResultMessage,
  Manifest, ManifestBody, NonEmpty, OnlineRolePolicy, ReleaseProposal, RootBody,
  RootRolePolicy, Signature, Submission, Unit,
} from "./registry-v1.d.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assignable<A, B> = [A] extends [B] ? true : false;
type Accept<T extends true> = T;
type Reject<T extends false> = T;
type Publish = Extract<Submission, { action: "publish" }>;
type CodeProfile = Pick<Extract<Unit, { execution: "trusted-realm" }>, "kind" | "execution" | "entry">;
type CodecProfile = Pick<Extract<Unit, { execution: "isolated-codec" }>, "kind" | "execution" | "entry">;

export type PositiveCases = [
  Accept<Assignable<{ threshold: 1; keyIds: readonly [Digest] }, OnlineRolePolicy>>,
  Accept<Assignable<{ threshold: 2; keyIds: readonly [Digest, Digest, Digest] }, RootRolePolicy>>,
  Accept<Equal<RootBody["roles"]["release"]["threshold"], 1>>,
  Accept<Equal<RootBody["roles"]["catalog"]["threshold"], 1>>,
  Accept<Equal<RootBody["roles"]["revocation"]["threshold"], 1>>,
  Accept<Assignable<{ kind: "plugin"; execution: "isolated-codec"; entry: string }, CodecProfile>>,
  Accept<Assignable<{ kind: "mod"; execution: "trusted-realm"; entry: string }, CodeProfile>>,
  Accept<Equal<ManifestBody["source"], CandidateSource>>,
  Accept<Equal<Publish["proposal"]["signed"]["source"], CandidateSource>>,
  Accept<Equal<InstallIntentMessage["intent"], InstallIntent>>,
  Accept<Equal<Signature<"root">["alg"], "slh-dsa-sha2-192s">>,
  Accept<Equal<Signature<"publisher">["alg"], "ml-dsa-65">>,
];

export type NegativeCases = [
  Reject<Assignable<{ threshold: 2; keyIds: readonly [Digest, Digest] }, OnlineRolePolicy>>,
  Reject<Assignable<{ threshold: 1; keyIds: readonly [] }, OnlineRolePolicy>>,
  Reject<Assignable<{ kind: "mod"; execution: "isolated-codec"; entry: string }, CodecProfile | CodeProfile>>,
  Reject<Assignable<{ kind: "datapack"; execution: "trusted-realm"; entry: string }, CodecProfile | CodeProfile>>,
  Reject<Assignable<Omit<ManifestBody, "source">, ManifestBody>>,
  Reject<"source" extends keyof Publish ? true : false>,
  Reject<Assignable<readonly [Signature<"release">, Signature<"publisher">], Manifest["signatures"]>>,
  Reject<Assignable<readonly [Signature<"publisher">], Manifest["signatures"]>>,
  Reject<Assignable<Manifest["signatures"], ReleaseProposal["signatures"]>>,
  Reject<Assignable<readonly [], NonEmpty<Unit>>>,
  Reject<"approved" extends keyof InstallIntent ? true : false>,
  Reject<Assignable<{ schema: 1; registry: "weftale.official"; type: "install-result"; requestId: string; status: "failed" }, InstallResultMessage>>,
];
