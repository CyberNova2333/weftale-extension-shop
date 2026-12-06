import {
  computeGrantedPermissionsDigest,
  createChallengeBroker,
  createOperationApproval,
  diffClosurePermissions,
  evaluateRuntimeRevocations,
  executeManagedActivation,
  highestExecutionTier,
  matchRevocation,
  parseInstallIntentUrl,
  planUninstall,
  resolveInstallClosure,
  summarizeClosurePermissions,
} from '../src/installer/index.mjs';
import type { InstallIntent, Manifest, Root } from '../src/protocol/index.mjs';

const parsed: Readonly<InstallIntent> = parseInstallIntentUrl(
  'https://weftale.cbnv.me/install#v=1&registry=weftale.official&id=atelier.amber-folio&version=1.2.0',
);

const broker = createChallengeBroker({ allowedOrigin: 'https://shop.weftale.cbnv.me' });
const challenge = broker.issueChallenge();
const reply = broker.verifyReply(
  {
    schema: 1,
    registry: 'weftale.official',
    type: 'install-request',
    requestId: challenge.requestId,
    challenge: challenge.challenge,
    intent: parsed,
  },
  { origin: 'https://shop.weftale.cbnv.me', sourceMatches: true },
);

void reply;
void computeGrantedPermissionsDigest;
void diffClosurePermissions;
void evaluateRuntimeRevocations;
void executeManagedActivation;
void createOperationApproval;
void highestExecutionTier;
void matchRevocation;
void planUninstall;
void resolveInstallClosure;
void summarizeClosurePermissions;
type _CheckManifest = Manifest;
type _CheckRoot = Root;
