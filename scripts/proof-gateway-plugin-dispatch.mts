// Live-proof harness for PR #94154 / issue #94127 (plugin-registered gateway
// RPC dispatch through the live registry, while preserving the attached-registry
// authorization path added by #94343).
//
// Drives the patched, exported handleGatewayRequest() from
// src/gateway/server-methods.ts through three real scenarios and logs the
// observable authorize + dispatch outcome for each:
//
//   1. A plugin method registered AFTER the caller's startup methodRegistry
//      snapshot — the bug from #94127. Must dispatch via the live registry.
//   2. A request whose attached methodRegistry is NEWER than global runtime
//      state (#94343). Must authorize + dispatch from the attached snapshot.
//   3. A genuinely unknown method — must still fail closed.
//
// Run: pnpm exec tsx scripts/proof-gateway-plugin-dispatch.mts
//
// All identifiers below are synthetic; no real session keys or scopes are used.

import { createEmptyPluginRegistry } from "../src/plugins/registry-empty.js";
import { resetPluginRuntimeStateForTest, setActivePluginRegistry } from "../src/plugins/runtime.js";
import {
  createGatewayMethodRegistry,
  createPluginGatewayMethodDescriptor,
} from "../src/gateway/methods/registry.js";
import { WRITE_SCOPE } from "../src/gateway/operator-scopes.js";
import { handleGatewayRequest } from "../src/gateway/server-methods.js";
import type { GatewayRequestHandler } from "../src/gateway/server-methods/types.js";

const log = (...parts: unknown[]) => console.log(...parts);

type Outcome = { ok: boolean; payload?: unknown; error?: unknown; dispatched: boolean };

async function drive(
  label: string,
  opts: {
    method: string;
    scopes: string[];
    // Build the active (live) plugin registry for this scenario.
    seedActive: (reg: ReturnType<typeof createEmptyPluginRegistry>, handler: GatewayRequestHandler) => void;
    // Build the caller-attached startup snapshot registry, or omit for none.
    attached?: (handler: GatewayRequestHandler) => ReturnType<typeof createGatewayMethodRegistry>;
  },
): Promise<Outcome> {
  resetPluginRuntimeStateForTest();
  log("");
  log(`=== ${label} ===`);

  let dispatched = false;
  const handler: GatewayRequestHandler = ({ respond }) => {
    dispatched = true;
    respond(true, { ok: true, method: opts.method });
  };

  const active = createEmptyPluginRegistry();
  opts.seedActive(active, handler);
  setActivePluginRegistry(active);

  const attachedRegistry = opts.attached?.(handler);
  log(`> method=${opts.method} scopes=${JSON.stringify(opts.scopes)} attachedSnapshot=${attachedRegistry ? "present" : "none"}`);

  let outcome: Outcome = { ok: false, dispatched: false };
  const respond = (ok: boolean, payload: unknown, error: unknown) => {
    outcome = { ok, payload, error, dispatched };
  };

  await handleGatewayRequest({
    req: { type: "req", id: "proof-94154", method: opts.method, params: { hello: "world" } },
    respond,
    client: {
      connId: "conn-proof",
      connect: {
        role: "operator",
        scopes: opts.scopes,
        client: { id: "cli", version: "test", platform: "linux", mode: "cli" },
        minProtocol: 1,
        maxProtocol: 1,
      },
    } as Parameters<typeof handleGatewayRequest>[0]["client"],
    isWebchatConnect: () => false,
    context: { logGateway: { warn: () => {} } } as unknown as Parameters<
      typeof handleGatewayRequest
    >[0]["context"],
    methodRegistry: attachedRegistry,
  });

  log(`< dispatched=${outcome.dispatched} ok=${outcome.ok} payload=${JSON.stringify(outcome.payload)}`);
  if (outcome.error) log(`< error=${JSON.stringify(outcome.error)}`);
  return outcome;
}

function seedPlugin(
  reg: ReturnType<typeof createEmptyPluginRegistry>,
  method: string,
  handler: GatewayRequestHandler,
) {
  reg.gatewayHandlers[method] = handler;
  reg.gatewayMethodDescriptors.push(
    createPluginGatewayMethodDescriptor({ pluginId: "demo", name: method, handler, scope: WRITE_SCOPE }),
  );
}

async function main() {
  log("=== PR #94154 gateway plugin dispatch: live-proof harness ===");
  log("Driving the patched, exported handleGatewayRequest() with real plugin");
  log("registries. All identifiers are synthetic.");

  // Scenario 1 — the #94127 bug: plugin method registered AFTER the caller's
  // startup snapshot. The attached snapshot is EMPTY; the live registry owns it.
  const s1 = await drive("late-registered plugin method, stale startup snapshot (#94127 fix)", {
    method: "demo.ping",
    scopes: [WRITE_SCOPE],
    seedActive: (reg, h) => seedPlugin(reg, "demo.ping", h),
    attached: () => createGatewayMethodRegistry([]),
  });

  // Scenario 2 — the #94343 case that must be PRESERVED: the attached snapshot
  // owns the method, but global runtime state is empty (stale). Authorization
  // and dispatch must come from the attached snapshot.
  const s2 = await drive("attached registry newer than global state (#94343 preserved)", {
    method: "workboard.cards.dispatch",
    scopes: ["operator.write"],
    seedActive: () => {
      /* global plugin registry intentionally empty / stale */
    },
    attached: (h) =>
      createGatewayMethodRegistry([
        createPluginGatewayMethodDescriptor({
          pluginId: "workboard",
          name: "workboard.cards.dispatch",
          handler: h,
          scope: "operator.write",
        }),
      ]),
  });

  // Scenario 3 — control: an unknown method owned by neither registry must still
  // fail closed (no accidental dispatch).
  const s3 = await drive("unknown method fails closed (control)", {
    method: "demo.does-not-exist",
    scopes: [WRITE_SCOPE],
    seedActive: () => {},
    attached: () => createGatewayMethodRegistry([]),
  });

  log("");
  log("=== Summary ===");
  log(`#94127 late-registered plugin dispatched ........ ${s1.dispatched && s1.ok ? "PASS" : "FAIL"}`);
  log(`#94343 attached-registry dispatch preserved ..... ${s2.dispatched && s2.ok ? "PASS" : "FAIL"}`);
  log(`unknown method still fails closed ............... ${!s3.dispatched && !s3.ok ? "PASS" : "FAIL"}`);
  log("=== Done. ===");

  resetPluginRuntimeStateForTest();
  const allPass = s1.dispatched && s1.ok && s2.dispatched && s2.ok && !s3.dispatched && !s3.ok;
  if (!allPass) process.exitCode = 1;
}

void main();
