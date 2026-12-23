import assert from "node:assert/strict";
import test from "node:test";
import register from "../src/index.ts";

function session(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10000 });
  const tools = new Map();
  const events = new Map();
  const commands = new Map();
  const deliveries = [];
  const notices = [];
  register({
    registerTool: tool => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    registerMessageRenderer() {},
    on: (name, handler) => events.set(name, handler),
    sendMessage: (message, options) => deliveries.push({ message, options }),
  });
  return {
    deliveries, notices,
    schedule: (delay, message = "检查任务进度") =>
      tools.get("schedule_wakeup").execute("call", { delay, message }),
    cancel: id => tools.get("cancel_wakeup").execute("call", { id }),
    command: args => commands.get("wakeups").handler(args, {
      ui: { notify: text => notices.push(text) },
    }),
    shutdown: () => events.get("session_shutdown")(),
  };
}

test("delivers one follow-up at the requested time and removes it", async t => {
  const s = session(t);
  const { details } = await s.schedule("2m30s");
  assert.equal(details.delayMs, 150000);
  t.mock.timers.tick(149999);
  assert.equal(s.deliveries.length, 0);
  t.mock.timers.tick(1);
  assert.equal(s.deliveries.length, 1);
  const { message, options } = s.deliveries[0];
  assert.deepEqual(options, { triggerTurn: true, deliverAs: "followUp" });
  assert.equal(message.customType, "scheduled-wakeup");
  assert.equal(message.details.id, details.id);
  assert.equal(message.details.message, "检查任务进度");
  assert.equal((await s.cancel(details.id)).details.notFound, true);
  t.mock.timers.tick(150000);
  assert.equal(s.deliveries.length, 1);
});

test("enforces delay limits and rejects empty messages", async t => {
  const s = session(t);
  for (const delay of ["999ms", "24h1s", "bad", "-1"]) {
    assert.equal((await s.schedule(delay)).isError, true);
  }
  assert.equal((await s.schedule("30s", " ")).isError, true);
  assert.equal((await s.schedule("1")).details.pendingCount, 1);
  assert.equal((await s.schedule("24h")).details.pendingCount, 2);
  assert.equal((await s.cancel()).details.cancelled, 2);
  t.mock.timers.tick(86400000);
  assert.equal(s.deliveries.length, 0);
});

test("tool and /wakeups operate on the same timers", async t => {
  const s = session(t);
  await s.schedule("1.5m", "later");
  await s.schedule("3s", "first");
  await s.schedule("10s", "next");
  await s.command("");
  assert.match(s.notices.at(-1), /^w2 .*first\nw3 .*next\nw1 .*later$/);
  await s.command("cancel w2");
  assert.equal((await s.cancel("w3")).details.pendingCount, 1);
  await s.command("clear");
  assert.equal((await s.cancel()).details.cancelled, 0);
  t.mock.timers.tick(90000);
  assert.equal(s.deliveries.length, 0);
});

test("shutdown clears pending timers", async t => {
  const s = session(t);
  await s.schedule("1s");
  await s.shutdown();
  assert.equal((await s.cancel()).details.cancelled, 0);
  t.mock.timers.tick(1000);
  assert.equal(s.deliveries.length, 0);
});
