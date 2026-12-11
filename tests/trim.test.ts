import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collapseSystemMessages,
  getSystemMessageText,
  renderSystemMessageUpdate,
  type SystemMessage,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import piTrim from "../extensions/index.ts";
import { trimSystemMessage, trimText, formatStatus, formatDiff, type Change } from "../lib/trim.ts";

async function withTempAgentDir<T>(fn: (agentDir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pi-trim-agent-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

const identity = "You are an expert coding assistant operating inside pi, a coding agent harness.";
const newIdentity = "You are a coding assistant running inside pi, a coding agent harness.";
const helperSentence = "Help users inspect files, run commands, and modify code.";
const newPreamble = `${newIdentity} ${helperSentence}`;
const docs = "<docs>\nPi documentation (read only when the user asks about pi itself):\n- Main documentation: /opt/pi/README.md\n</docs>";
const rule = "- You can inspect PI_* environment variables for current model and session details.";
const fixture = (): SystemMessage => ({
  role: "system", content: "", timestamp: 1,
  sections: { preamble: identity + " Keep coding.", docs,
    rules: `<rules>\n- Keep tests\n${rule}\n- Be concise\n</rules>`,
    project_context: `<project_context>\n${identity}\n${docs}\n${rule}\nUse pi in the math library.\n</project_context>`,
    skills: "<skills>\nRead pi-sdk docs when asked.\n</skills>",
    addendum: docs, tools: "<tools>\nread, bash, edit, write\n</tools>", cwd: "<cwd>\n/workspace\n</cwd>" },
  toolsAdded: [{ name: "read", description: "Read Pi docs", parameters: { type: "object", properties: {} } }],
});

test("removes only recognized boilerplate while preserving instructions and tool declarations", () => {
  const message = fixture();
  const saved = structuredClone(message);
  const changes: Change[] = [];
  const result = trimSystemMessage(message, changes);
  assert.equal(result.sections?.docs, null);
  assert.equal(result.sections?.preamble, "You are an expert coding assistant. Keep coding.");
  assert.equal(result.sections?.rules, "<rules>\n- Keep tests\n- Be concise\n</rules>");
  for (const key of ["project_context", "skills", "addendum", "tools", "cwd"]) assert.equal(result.sections?.[key], message.sections?.[key]);
  assert.strictEqual(result.toolsAdded, message.toolsAdded);
  assert.deepEqual(message, saved);
  assert.equal(changes.length, 3);
});

for (const { version, identity: before, replacement, preamble } of [
  {
    version: "Pi 1.4.0",
    identity,
    replacement: "You are an expert coding assistant.",
    preamble: `${identity} You help users by reading files, executing commands, editing code, and writing new files.`,
  },
  {
    version: "Pi 1.5.0",
    identity: newIdentity,
    replacement: "You are a coding assistant.",
    preamble: newPreamble,
  },
]) {
  test(`trims the ${version} identity without dropping the remaining preamble in default mode`, () => {
    const options = { mode: "default" } as const;
    const expected = replacement + preamble.slice(before.length);
    const change: Change = { section: "Pi identity", before, after: replacement };
    const textChanges: Change[] = [];
    assert.equal(trimText(preamble, textChanges, options), expected);
    assert.deepEqual(textChanges, [change]);
    assert.equal(formatDiff(textChanges), `--- Pi identity\n- ${before}\n+ ${replacement}`);

    const messages: SystemMessage[] = [
      { role: "system", content: preamble, timestamp: 0 },
      { role: "system", content: [{ type: "text", text: preamble }], timestamp: 0 },
      { role: "system", content: "", sections: { preamble }, timestamp: 0 },
    ];
    const expectedContents = [expected, [{ type: "text", text: expected }], ""];
    for (const [index, message] of messages.entries()) {
      const original = structuredClone(message);
      const changes: Change[] = [];
      const result = trimSystemMessage(message, changes, options);
      assert.deepEqual(result.content, expectedContents[index]);
      if (message.sections) assert.equal(result.sections?.preamble, expected);
      assert.deepEqual(changes, [change]);
      assert.deepEqual(message, original);
      const repeatedChanges: Change[] = [];
      assert.deepEqual(trimSystemMessage(result, repeatedChanges, options), result);
      assert.deepEqual(repeatedChanges, []);
    }
  });
}

test("implicit aggressive mode removes only the exact helper sentence after the Pi identity", () => {
  const customTail = ` Keep this instruction: ${helperSentence}`;
  const text = newPreamble + customTail;
  const expected = "You are a coding assistant." + customTail;
  assert.equal(trimText(text), expected);
  assert.equal(trimText(helperSentence), helperSentence);
  assert.equal(trimText(newPreamble + "..."), "You are a coding assistant. " + helperSentence + "...");
  const message: SystemMessage = { role: "system", content: [{ type: "text", text }], timestamp: 0 };
  assert.deepEqual(trimSystemMessage(message).content, [{ type: "text", text: expected }]);
});

test("retains null section deletions and tool additions/removals in mid-session updates", () => {
  const update: SystemMessage = { role: "system", content: "", timestamp: 2, sections: { docs, skills: null }, toolsRemoved: [{ name: "bash" }] };
  const result = trimSystemMessage(update);
  assert.deepEqual(result.sections, { docs: null, skills: null });
  assert.strictEqual(result.toolsRemoved, update.toolsRemoved);
});

test("unknown docs, preambles, environment rules, and section names pass through", () => {
  const message: SystemMessage = { role: "system", content: "Do not remove pi, docs, or PI_*.", timestamp: 0,
    sections: { docs: "<docs>\nProduct documentation\n</docs>", preamble: "Custom " + identity, rules: "- Preserve PI_* values", custom: docs } };
  assert.deepEqual(trimSystemMessage(message), message);
});

test("new identity matching remains limited to an exact preamble prefix", () => {
  for (const text of [
    `Custom ${newPreamble}`,
    `\n${newPreamble}`,
    newPreamble.replace("running inside pi", "running outside pi"),
    newPreamble.replace("a coding agent harness", "a custom agent harness"),
    `<project_context>\n${newPreamble}\n</project_context>`,
  ]) {
    const changes: Change[] = [];
    assert.equal(trimText(text, changes), text);
    assert.deepEqual(changes, []);
  }
  const message: SystemMessage = { role: "system", content: "", timestamp: 0,
    sections: { preamble: `Custom ${newPreamble}`, project_context: newPreamble, addendum: newPreamble } };
  assert.deepEqual(trimSystemMessage(message), message);
});

test("opaque prompts preserve nested project and user addendum blocks", () => {
  const text = [identity, `<rules>\n${rule}\n- Keep this\n</rules>`, docs,
    `<project_context>\n${docs}\n${identity}\n${rule}\n</project_context>`,
    `<addendum>\n${docs}\n</addendum>`].join("\n\n");
  const result = trimText(text);
  assert.ok(result.startsWith("You are an expert coding assistant."));
  assert.ok(result.includes(`<project_context>\n${docs}\n${identity}\n${rule}\n</project_context>`));
  assert.ok(result.includes(`<addendum>\n${docs}\n</addendum>`));
  assert.ok(result.includes("<rules>\n- Keep this\n</rules>"));
});

test("plain legacy trailing docs are trimmed conservatively", () => {
  const text = `${identity}\n${rule}\nPi documentation (read only when asked):\n- Main docs: /pi`;
  assert.equal(trimText(text), "You are an expert coding assistant.\n");
  assert.equal(trimText("Custom instructions about <docs>inline</docs>"), "Custom instructions about <docs>inline</docs>");
});

test("text block content is cloned, and repeated transforms are idempotent", () => {
  const message = { ...fixture(), content: [{ type: "text" as const, text: identity }] };
  const result = trimSystemMessage(message);
  assert.notStrictEqual(result.content, message.content);
  assert.deepEqual(trimSystemMessage(result), result);
  assert.equal(message.content[0].text, identity);
});

test("extension handles all system updates and leaves user/tool messages untouched", async () => {
  await withTempAgentDir(async () => {
    const handlers = new Map<string, (event: any) => any>();
    const commands = new Map<string, any>();
    piTrim({ on: (name: string, handler: any) => handlers.set(name, handler), registerCommand: (name: string, command: any) => commands.set(name, command) } as unknown as ExtensionAPI);
    const user = { role: "user", content: docs, timestamp: 0 };
    const tool = { role: "toolResult", content: [{ type: "text", text: docs }] };
    const system = fixture();
    const event = { messages: [system, user, tool, { role: "system", content: "", sections: { docs }, timestamp: 3 }] };
    const result = handlers.get("context_with_system")!(event);
    assert.equal(result.messages[0].sections.docs, null);
    assert.strictEqual(result.messages[1], user);
    assert.strictEqual(result.messages[2], tool);
    assert.equal(result.messages[3].sections.docs, null);
    assert.equal(system.sections?.docs, docs);
    const notifications: string[] = [];
    const ctx = { hasUI: true, ui: { notify: (text: string) => notifications.push(text) }, getSystemPrompt: () => identity };
    await commands.get("pi-trim").handler("status", ctx);
    assert.match(notifications.pop()!, /Last request: text across 2 system message/);
    await commands.get("pi-trim").handler("diff", ctx);
    assert.match(notifications.pop()!, /Pi documentation/);
    handlers.get("session_start")!({});
    await commands.get("pi-trim").handler("status", ctx);
    assert.match(notifications.pop()!, /Preview/);
  });
});

test("extension trims the new identity and reports it in request and preview diffs", async () => {
  await withTempAgentDir(async () => {
    const handlers = new Map<string, (event: any) => any>();
    const commands = new Map<string, any>();
    piTrim({ on: (name: string, handler: any) => handlers.set(name, handler), registerCommand: (name: string, command: any) => commands.set(name, command) } as unknown as ExtensionAPI);
    const system: SystemMessage = { role: "system", content: "", timestamp: 0,
      sections: { preamble: newPreamble, project_context: newPreamble } };
    const user = { role: "user", content: newPreamble, timestamp: 0 };
    const result = handlers.get("context_with_system")!({ messages: [system, user] });
    assert.equal(result.messages[0].sections.preamble, "You are a coding assistant.");
    assert.equal(result.messages[0].sections.project_context, newPreamble);
    assert.equal(system.sections?.preamble, newPreamble);
    assert.strictEqual(result.messages[1], user);

    const notifications: string[] = [];
    const ctx = { hasUI: true, ui: { notify: (text: string) => notifications.push(text) }, getSystemPrompt: () => newPreamble };
    const expectedDiff = `--- Pi identity\n- ${newPreamble}\n+ You are a coding assistant.`;
    await commands.get("pi-trim").handler("diff", ctx);
    assert.equal(notifications.pop(), expectedDiff);
    await commands.get("pi-trim").handler("status", ctx);
    assert.match(notifications.pop()!, /Changed sections: Pi identity/);
    handlers.get("session_start")!({});
    await commands.get("pi-trim").handler("diff", ctx);
    assert.equal(notifications.pop(), expectedDiff);
  });
});

const pi15Tools = [
  "<tools>",
  "- read: Read file contents",
  "- bash: Execute bash commands (ls, grep, find, etc.)",
  "",
  "Additional tools may be available.",
  "</tools>",
].join("\n");
const pi14Tools = [
  "<tools>",
  "- read: Read file contents",
  "",
  "In addition to the tools above, you may have access to other custom tools depending on the project.",
  "</tools>",
].join("\n");
const piEmptyTools = "<tools>\n(none)\n\nAdditional tools may be available.\n</tools>";

test("aggressive mode strips recognized Pi tools sections across Pi versions while keeping tool declarations", () => {
  for (const toolsSection of [pi15Tools, pi14Tools, piEmptyTools]) {
    const message: SystemMessage = {
      ...fixture(),
      sections: { ...fixture().sections, tools: toolsSection },
    };
    const original = structuredClone(message);
    const changes: Change[] = [];
    const result = trimSystemMessage(message, changes, { mode: "aggressive" });
    assert.equal(result.sections?.tools, null);
    assert.equal(result.sections?.docs, null);
    assert.equal(result.sections?.rules, "<rules>\n- Keep tests\n- Be concise\n</rules>");
    assert.strictEqual(result.toolsAdded, message.toolsAdded);
    assert.deepEqual(message, original);
    assert.ok(changes.some((change) => change.section === "Pi tools list" && change.before === toolsSection));
    const repeatedChanges: Change[] = [];
    assert.deepEqual(trimSystemMessage(result, repeatedChanges, { mode: "aggressive" }), result);
    assert.deepEqual(repeatedChanges, []);
  }
});

test("aggressive mode trims recognized XML and legacy tools blocks in plain text without breaking spacing", () => {
  const xmlPrompt = [newPreamble, pi15Tools, `<rules>\n${rule}\n- Be concise\n</rules>`, docs, "<cwd>\n/workspace\n</cwd>"].join("\n\n");
  const xmlChanges: Change[] = [];
  assert.equal(
    trimText(xmlPrompt, xmlChanges, { mode: "aggressive" }),
    "You are a coding assistant.\n\n<rules>\n- Be concise\n</rules>\n\n<cwd>\n/workspace\n</cwd>",
  );
  assert.deepEqual(xmlChanges.map((change) => change.section), ["Pi identity", "Pi tools list", "Pi environment rule", "Pi documentation"]);

  const singleNewlinePrompt = `${pi15Tools}\n<rules>\n- Be concise\n</rules>`;
  assert.equal(trimText(singleNewlinePrompt, [], { mode: "aggressive" }), "<rules>\n- Be concise\n</rules>");

  const trailingTools = "You are a coding assistant.\n\n" + pi15Tools + "\n";
  assert.equal(trimText(trailingTools, [], { mode: "aggressive" }), "You are a coding assistant.");

  const legacyPrompt = [
    identity,
    "",
    "Available tools:\n- read: Read file contents\n\nIn addition to the tools above, you may have access to other custom tools depending on the project.",
    "",
    `Guidelines:\n${rule}\n- Be concise`,
    "",
    "Pi documentation (read only when asked):\n- Main docs: /pi",
  ].join("\n");
  assert.equal(
    trimText(legacyPrompt, [], { mode: "aggressive" }),
    "You are an expert coding assistant.\n\nGuidelines:\n- Be concise\n\n",
  );
});

test("aggressive mode preserves custom and nested tools sections", () => {
  const customMessage = fixture(); // sections.tools is "<tools>\nread, bash, edit, write\n</tools>"
  const changes: Change[] = [];
  const result = trimSystemMessage(customMessage, changes, { mode: "aggressive" });
  assert.equal(result.sections?.tools, customMessage.sections?.tools);
  assert.ok(!changes.some((change) => change.section === "Pi tools list"));

  const nestedText = [
    newPreamble,
    pi15Tools,
    `<project_context>\n${pi15Tools}\n</project_context>`,
    `<addendum>\n${pi14Tools}\n</addendum>`,
  ].join("\n\n");
  const trimmedNested = trimText(nestedText, [], { mode: "aggressive" });
  assert.ok(trimmedNested.includes(`<project_context>\n${pi15Tools}\n</project_context>`));
  assert.ok(trimmedNested.includes(`<addendum>\n${pi14Tools}\n</addendum>`));
  assert.equal(trimmedNested.indexOf(pi15Tools), trimmedNested.indexOf("<project_context>") + "<project_context>\n".length);
});

test("/pi-trim mode toggles and sets modes, updates previews and requests, and restores from session branch", async () => {
  await withTempAgentDir(async () => {
    const handlers = new Map<string, (event: any, ctx?: any) => any>();
    const commands = new Map<string, any>();
    const entries: Array<{ type: string; customType: string; data: unknown }> = [];
    piTrim({
      on: (name: string, handler: any) => handlers.set(name, handler),
      registerCommand: (name: string, command: any) => commands.set(name, command),
      appendEntry: (customType: string, data: unknown) => {
        entries.push({ type: "custom", customType, data });
      },
    } as unknown as ExtensionAPI);

    const cmd = commands.get("pi-trim");
    assert.deepEqual(cmd.getArgumentCompletions("")?.map((item: any) => item.value), ["status", "diff", "mode"]);
    assert.deepEqual(cmd.getArgumentCompletions("mode ")?.map((item: any) => item.value), ["mode default", "mode aggressive"]);
    assert.deepEqual(cmd.getArgumentCompletions("mode a")?.map((item: any) => item.value), ["mode aggressive"]);
    assert.equal(cmd.getArgumentCompletions("status "), null);

    const notifications: Array<{ text: string; level?: string }> = [];
    const basePrompt = [newPreamble, pi15Tools, docs].join("\n\n");
    const branchEntries = () => entries;
    const ctx = {
      hasUI: true,
      ui: { notify: (text: string, level?: string) => notifications.push({ text, level }) },
      getSystemPrompt: () => basePrompt,
      sessionManager: { getBranch: branchEntries },
    };

    // A fresh session starts in aggressive mode. Switch to default to populate a conservative snapshot.
    await cmd.handler("status", ctx);
    assert.match(notifications.pop()!.text, /Mode: aggressive/);
    await cmd.handler("mode default", ctx);
    assert.match(notifications.pop()!.text, /mode set to default/);
    const system: SystemMessage = { role: "system", content: "", timestamp: 0, sections: { preamble: newPreamble, tools: pi15Tools, docs } };
    const defaultRes = handlers.get("context_with_system")!({ messages: [system] }, ctx);
    assert.equal(defaultRes.messages[0].sections.tools, pi15Tools);
    assert.equal(defaultRes.messages[0].sections.preamble, `You are a coding assistant. ${helperSentence}`);
    assert.equal(defaultRes.messages[0].sections.docs, null);

    // Toggle mode -> aggressive: invalidates stale snapshot immediately and persists entry.
    await cmd.handler("mode", ctx);
    assert.match(notifications.pop()!.text, /mode set to aggressive/);
    assert.deepEqual(entries.at(-1), { type: "custom", customType: "pi-trim-mode", data: { mode: "aggressive" } });

    await cmd.handler("status", ctx);
    const statusAfterToggle = notifications.pop()!.text;
    assert.match(statusAfterToggle, /Mode: aggressive/);
    assert.match(statusAfterToggle, /Preview/);
    assert.match(statusAfterToggle, /Pi tools list/);

    // Explicit mode same as current notifies without appending duplicate entry.
    const countBeforeNoop = entries.length;
    await cmd.handler("mode aggressive", ctx);
    assert.match(notifications.pop()!.text, /already aggressive/);
    assert.equal(entries.length, countBeforeNoop);

    // Invalid mode argument warns without changing mode.
    await cmd.handler("mode invalid", ctx);
    assert.equal(notifications.at(-1)!.level, "warning");
    assert.match(notifications.pop()!.text, /Usage: \/pi-trim mode/);

    // Next request in aggressive mode strips <tools> including "Additional tools may be available."
    // and suppresses redundant mid-session tools updates without dropping tool additions.
    const midSessionUpdate: SystemMessage = {
      role: "system",
      content: "",
      timestamp: 1,
      sections: { tools: pi15Tools, rules: "<rules>\n- Keep tests\n</rules>" },
      toolsAdded: [{ name: "grep", description: "Search files", parameters: { type: "object", properties: {} } }],
    };
    const aggressiveRes = handlers.get("context_with_system")!({ messages: [system, midSessionUpdate] }, ctx);
    assert.equal(aggressiveRes.messages[0].sections.tools, null);
    assert.equal(aggressiveRes.messages[0].sections.docs, null);
    assert.ok(!getSystemMessageText(aggressiveRes.messages[0]).includes("Additional tools may be available."));
    assert.equal("tools" in aggressiveRes.messages[1].sections, false);
    assert.equal(renderSystemMessageUpdate(aggressiveRes.messages[1]), 'Updated system prompt section "rules":\n\n<rules>\n- Keep tests\n</rules>');
    assert.strictEqual(aggressiveRes.messages[1].toolsAdded, midSessionUpdate.toolsAdded);

    const collapsed = collapseSystemMessages({ messages: aggressiveRes.messages } as unknown as TranscriptContext);
    const collapsedHead = collapsed.messages[0] as SystemMessage;
    assert.ok(!getSystemMessageText(collapsedHead).includes("Additional tools may be available."));
    assert.equal(collapsedHead.toolsAdded?.length, 1);

    const crlfPrompt = `${newPreamble}\r\n\r\n${pi15Tools.replaceAll("\n", "\r\n")}\r\n\r\n<cwd>\r\n/workspace\r\n</cwd>`;
    const crlfChanges: Change[] = [];
    assert.equal(
      trimText(crlfPrompt, crlfChanges, { mode: "aggressive" }),
      "You are a coding assistant.\r\n\r\n<cwd>\r\n/workspace\r\n</cwd>",
    );
    assert.ok(!formatDiff(crlfChanges).includes("\r"));

    // Forced-prompt content stripping also suppresses redundant mid-session sections.tools nulls.
    const forcedHead: SystemMessage = { role: "system", content: `${newPreamble}\n\n${pi15Tools}`, timestamp: 0 };
    const forcedUpdate: SystemMessage = { role: "system", content: "", timestamp: 2, sections: { tools: pi15Tools } };
    await cmd.handler("mode aggressive", ctx);
    const forcedRes = handlers.get("context_with_system")!({ messages: [forcedHead, forcedUpdate] }, ctx);
    assert.equal(forcedRes.messages[0].content, "You are a coding assistant.");
    assert.equal("tools" in forcedRes.messages[1].sections, false);

    // Explicit switch back to default.
    await cmd.handler("mode default", ctx);
    assert.match(notifications.pop()!.text, /mode set to default/);
    const backToDefault = handlers.get("context_with_system")!({ messages: [system] }, ctx);
    assert.equal(backToDefault.messages[0].sections.tools, pi15Tools);

    // Restore aggressive mode from branch on session_start / session_tree, and fall back to saved default on empty branch.
    entries.push({ type: "custom", customType: "pi-trim-mode", data: { mode: "aggressive" } });
    handlers.get("session_start")!({ type: "session_start", reason: "resume" }, ctx);
    const resumedRes = handlers.get("context_with_system")!({ messages: [system] }, ctx);
    assert.equal(resumedRes.messages[0].sections.tools, null);

    entries.length = 0;
    handlers.get("session_tree")!({ type: "session_tree" }, ctx);
    const resetRes = handlers.get("context_with_system")!({ messages: [system] }, ctx);
    assert.equal(resetRes.messages[0].sections.tools, pi15Tools);
  });
});

test("/pi-trim mode persists across new sessions via pi-trim.json while branch entries retain precedence", async (t) => {
  await withTempAgentDir(async (agentDir) => {
    const mount = () => {
      const handlers = new Map<string, (event: any, ctx?: any) => any>();
      const commands = new Map<string, any>();
      const entries: Array<{ type: string; customType: string; data: unknown }> = [];
      piTrim({
        on: (name: string, handler: any) => handlers.set(name, handler),
        registerCommand: (name: string, command: any) => commands.set(name, command),
        appendEntry: (customType: string, data: unknown) => {
          entries.push({ type: "custom", customType, data });
        },
      } as unknown as ExtensionAPI);
      const notifications: Array<{ text: string; level?: string }> = [];
      const ctx = {
        hasUI: true,
        ui: { notify: (text: string, level?: string) => notifications.push({ text, level }) },
        getSystemPrompt: () => newPreamble,
        sessionManager: { getBranch: () => entries },
      };
      return { handlers, cmd: commands.get("pi-trim"), entries, notifications, ctx };
    };

    const session1 = mount();
    await session1.cmd.handler("mode aggressive", session1.ctx);
    assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "pi-trim.json"), "utf8")), { mode: "aggressive" });

    // Brand-new session (new instance, empty branch) starts in aggressive mode.
    const session2 = mount();
    session2.handlers.get("session_start")!({ type: "session_start", reason: "new" }, session2.ctx);
    const sys: SystemMessage = { role: "system", content: "", timestamp: 0, sections: { preamble: newPreamble, tools: pi15Tools, docs } };
    assert.equal(session2.handlers.get("context_with_system")!({ messages: [sys] }, session2.ctx).messages[0].sections.tools, null);

    // Explicit branch entry (default) still takes precedence over saved global setting on resume.
    session2.entries.push({ type: "custom", customType: "pi-trim-mode", data: { mode: "default" } });
    session2.handlers.get("session_start")!({ type: "session_start", reason: "resume" }, session2.ctx);
    assert.equal(session2.handlers.get("context_with_system")!({ messages: [sys] }, session2.ctx).messages[0].sections.tools, pi15Tools);

    // Corrupt settings file falls back cleanly to aggressive mode.
    writeFileSync(join(agentDir, "pi-trim.json"), "{broken json");
    const session3 = mount();
    session3.handlers.get("session_start")!({ type: "session_start", reason: "startup" }, session3.ctx);
    assert.equal(session3.handlers.get("context_with_system")!({ messages: [sys] }, session3.ctx).messages[0].sections.tools, null);

    await t.test("symlinked settings are ignored and never overwritten", async (t) => {
      const target = join(agentDir, "target.json");
      writeFileSync(target, JSON.stringify({ mode: "default" }));
      rmSync(join(agentDir, "pi-trim.json"));
      try {
        symlinkSync(target, join(agentDir, "pi-trim.json"));
      } catch (error) {
        if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        t.skip("Windows does not grant permission to create file symlinks");
        return;
      }
      const session4 = mount();
      assert.equal(session4.handlers.get("context_with_system")!({ messages: [sys] }, session4.ctx).messages[0].sections.tools, null);
      await session4.cmd.handler("mode aggressive", session4.ctx);
      assert.equal(session4.notifications.at(-1)!.level, "warning");
      assert.match(session4.notifications.at(-1)!.text, /Could not save setting/);
      assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { mode: "default" });
    });
  });
});

test("reports estimates explicitly and never divides by zero", () => {
  assert.match(formatStatus("", "", [], "Preview"), /0.0%/);
  assert.match(formatStatus("abcd", "ab", [], "Preview"), /not provider billing/);
  assert.match(formatStatus("abcd", "ab", [], "Preview"), /Mode: aggressive/);
  assert.equal(formatDiff([]), "No recognized Pi boilerplate removed.");
});
