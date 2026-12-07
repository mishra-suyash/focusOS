/**
 * Shared by the verify:coach-mcp script: drives the real MCP tools in-process against one account, with a
 * fresh `ToolContext` per call (settings are cached per context, as they are per request in production),
 * and puts the account back the way it was.
 *
 * Only ever pointed at the free-to-modify test account; refuses any other email.
 */
import { createMcpHandler } from "@modelcontextprotocol/server";
import { adminAuth, adminDb } from "../../lib/firebase-admin";
import { userCol, userRef } from "../../lib/admin-writes";
import { createToolContext } from "../../lib/mcp/context";
import { buildMcpServer } from "../../lib/mcp/server";

export const TEST_EMAIL = "suyashbima@gmail.com";
const CLIENT_ID = "verify-coach-mcp";

export interface CallResult {
  isError: boolean;
  body: any;
  text: string;
}

// createMcpHandler warns once per call that JSON mode drops notifications; that is noise here.
const warn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes("responseMode")) return;
  warn(...args);
};


/**
 * A hard ceiling on Firestore reads for one run. The project's free-tier daily quota is shared with the
 * owner's production, and a run that exhausts it takes the app down with it, so every document the Admin SDK
 * returns is counted and the run aborts (and restores) before it can pass the budget.
 */
export const readsUsed = { count: 0, budget: Number(process.env.READ_BUDGET ?? 6000) };
let guarded = false;
function guardReads() {
  if (guarded) return;
  guarded = true;
  const db = adminDb();
  const proto = (value: object) => Object.getPrototypeOf(value) as { get: (...args: unknown[]) => Promise<unknown> };
  const charge = (n: number) => {
    readsUsed.count += Math.max(n, 1);
    if (readsUsed.count > readsUsed.budget) throw new Error(`READ_BUDGET exceeded (${readsUsed.count} > ${readsUsed.budget}); stopping to protect the shared quota.`);
  };
  const query = Object.getPrototypeOf(proto(db.collection("x"))) as { get: (...args: unknown[]) => Promise<{ size: number }> };
  const queryGet = query.get;
  query.get = async function (this: unknown, ...args: unknown[]) {
    const snap = await queryGet.apply(this, args);
    charge(snap.size);
    return snap;
  };
  const doc = proto(db.collection("x").doc("y"));
  const docGet = doc.get;
  doc.get = async function (this: unknown, ...args: unknown[]) {
    charge(1);
    return docGet.apply(this, args);
  };
  const firestore = proto(db) as unknown as { getAll: (...args: unknown[]) => Promise<unknown[]> };
  const getAll = firestore.getAll;
  firestore.getAll = async function (this: unknown, ...args: unknown[]) {
    const docs = await getAll.apply(this, args);
    charge(docs.length);
    return docs;
  };
}

export async function openHarness(collections: string[]) {
  guardReads();
  const user = await adminAuth().getUserByEmail(TEST_EMAIL);
  if (user.email !== TEST_EMAIL) throw new Error("Refusing to run against any account but the test account.");
  const uid = user.uid;
  let id = 1;

  async function call(name: string, args: Record<string, unknown> = {}): Promise<CallResult> {
    const ctx = createToolContext({ uid, scopes: ["read", "write"], clientId: CLIENT_ID, clientName: "verify", tokenKind: "access", tokenId: "t" } as never);
    const handler = createMcpHandler(() => buildMcpServer(ctx), { responseMode: "json" });
    const res = await handler.fetch(
      new Request("http://localhost/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } }) }),
      { authInfo: { token: "x", clientId: "x", scopes: ["read", "write"], extra: {} } as never }
    );
    const raw = await res.text();
    const line = raw.split("\n").find((l) => l.startsWith("data:"));
    const json = JSON.parse(line ? line.slice(5) : raw);
    const result = json.result ?? json;
    const text: string = result.content?.[0]?.text ?? JSON.stringify(json.error ?? json);
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* a plain-text refusal */
    }
    return { isError: Boolean(result.isError || json.error), body, text };
  }

  // Snapshot every collection the run might touch (and the settings doc), so cleanup is exact.
  const before = new Map<string, Map<string, string>>();
  for (const name of collections) {
    const snap = await userCol(uid, name).get();
    before.set(name, new Map(snap.docs.map((doc) => [doc.id, JSON.stringify(doc.data())])));
  }

  async function restore() {
    readsUsed.budget = Infinity; // cleanup must always be allowed to finish
    for (const name of collections) {
      const was = before.get(name)!;
      const snap = await userCol(uid, name).get();
      for (const doc of snap.docs) {
        if (!was.has(doc.id)) await adminDb().recursiveDelete(doc.ref);
        else if (was.get(doc.id) !== JSON.stringify(doc.data())) await doc.ref.set(JSON.parse(was.get(doc.id)!));
      }
      for (const [docId, data] of was) if (!snap.docs.some((doc) => doc.id === docId)) await userCol(uid, name).doc(docId).set(JSON.parse(data));
    }
    const activity = await userCol(uid, "mcpActivity").where("clientId", "==", CLIENT_ID).get();
    for (const doc of activity.docs) await doc.ref.delete();
  }

  return { uid, call, restore, userRef: () => userRef(uid), col: (name: string) => userCol(uid, name) };
}

let failed = 0;
let passed = 0;
export function check(label: string, ok: unknown, detail?: unknown) {
  if (ok) passed += 1;
  else {
    failed += 1;
    console.error(`  ✗ ${label}${detail !== undefined ? `\n      ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 500)}` : ""}`);
  }
}
export function summary(name: string) {
  console.log(`${name}: ${passed} passed, ${failed} failed (${readsUsed.count} Firestore reads counted)`);
  if (failed) process.exitCode = 1;
}
