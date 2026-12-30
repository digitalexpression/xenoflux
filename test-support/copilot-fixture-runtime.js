import { acquireCopilotAccount } from '../src/copilot-account-lock.js';
import { createCopilotRuntime } from '../src/copilot-runtime.js';

// The inert wire peer uses a synthetic account. All its profiles must share a
// real lease with one another, without claiming the developer's GitHub account.
export function fixtureCopilotRuntime(home) {
  return createCopilotRuntime({ acquireAccount: () => acquireCopilotAccount(home) });
}
