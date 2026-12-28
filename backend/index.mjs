#!/usr/bin/env node
// DopeHub module example: Quick Notes.
// Zero dependencies. Speaks JSON-RPC 2.0 over newline-delimited stdio.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";

let settings = {};
let dataDir = "";
let notes = [];
let dataFile = "";

const DEFAULTS = {
  sort_order: "newest",
  pinned_first: true,
  default_pinned: false,
  show_preview: true,
  max_preview: 4,
};

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function rpcError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function applySettings(next) {
  settings = { ...DEFAULTS, ...(next || {}) };
  const max = Math.min(10, Math.max(2, Number(settings.max_preview) || 4));
  settings.max_preview = max;
  notes = sortNotes(notes);
}

function loadNotes() {
  try {
    const raw = JSON.parse(fs.readFileSync(dataFile, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((n) => n && typeof n.text === "string")
      .map((n) => ({
        id: String(n.id || randomUUID()),
        text: n.text,
        pinned: Boolean(n.pinned),
        createdAt: Number(n.createdAt) || Date.now(),
      }));
  } catch {
    return [];
  }
}

function saveNotes() {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = path.join(dataDir, "notes.json.tmp");
  fs.writeFileSync(tmp, JSON.stringify(notes, null, 2), "utf8");
  fs.renameSync(tmp, dataFile);
}

function sortNotes(list) {
  const sorted = [...list];
  sorted.sort((a, b) => {
    if (settings.pinned_first && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return settings.sort_order === "oldest" ? a.createdAt - b.createdAt : b.createdAt - a.createdAt;
  });
  return sorted;
}

function clip(text, max) {
  const value = String(text).replace(/\s+/g, " ").trim();
  return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

function formatDate(timestamp) {
  try {
    return new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString();
  }
}

function buildPanel() {
  const blocks = [];
  const pinned = notes.filter((n) => n.pinned).length;
  blocks.push({
    type: "stats",
    items: [
      { label: "Всего заметок", value: String(notes.length) },
      { label: "Закреплено", value: String(pinned) },
      { label: "Порядок", value: settings.sort_order === "oldest" ? "Старые" : "Новые" },
    ],
  });
  if (!settings.show_preview) {
    blocks.push({
      type: "callout",
      tone: "info",
      title: "Предпросмотр скрыт",
      text: "Список заметок отключён в настройках. Включите «Показывать список заметок», чтобы видеть записи на панели.",
    });
    return { blocks };
  }
  const shown = sortNotes(notes).slice(0, settings.max_preview);
  blocks.push({
    type: "list",
    title: "Последние заметки",
    empty: "Пока нет ни одной заметки. Нажмите «Добавить заметку», чтобы создать первую.",
    items: shown.map((n) => ({
      title: clip(n.text, 140),
      subtitle: formatDate(n.createdAt),
      badge: n.pinned ? "Закреплено" : undefined,
    })),
  });
  return { blocks };
}

function runAction(action, inputs) {
  if (action === "add_note") {
    const text = String(inputs?.text ?? "").trim();
    if (!text) throw rpcError(-32602, "Текст заметки не может быть пустым.");
    if (text.length > 2000) throw rpcError(-32602, "Заметка длиннее 2000 символов.");
    notes.push({
      id: randomUUID(),
      text,
      pinned: Boolean(settings.default_pinned),
      createdAt: Date.now(),
    });
    notes = sortNotes(notes);
    saveNotes();
    return { message: "Заметка добавлена" };
  }
  if (action === "clear_notes") {
    const count = notes.length;
    notes = [];
    saveNotes();
    return { message: count > 0 ? `Удалено заметок: ${count}` : "Заметок и так не было" };
  }
  throw rpcError(-32601, `Неизвестное действие: ${action}`);
}

function handle(request) {
  const { method, params = {} } = request;
  switch (method) {
    case "initialize": {
      dataDir = String(params?.module?.dataDir ?? "");
      if (!dataDir) throw rpcError(-32602, "Не передан каталог данных модуля.");
      fs.mkdirSync(dataDir, { recursive: true });
      dataFile = path.join(dataDir, "notes.json");
      applySettings(params.settings);
      notes = sortNotes(loadNotes());
      return { name: "notes", ready: true };
    }
    case "ping":
      return { pong: true, notes: notes.length };
    case "call": {
      const operation = params.method;
      const operationParams = params.params || {};
      if (operation === "getPanel") return buildPanel();
      if (operation === "runAction") {
        return runAction(String(operationParams.action || ""), operationParams.inputs || {});
      }
      throw rpcError(-32601, `Неизвестный метод: ${operation}`);
    }
    case "shutdown":
      setTimeout(() => process.exit(0), 10);
      return { ok: true };
    default:
      throw rpcError(-32601, `Неизвестный метод: ${method}`);
  }
}

function handleNotification(message) {
  if (message.method === "settingsChanged") {
    applySettings(message.params?.settings);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
process.stdin.on("end", () => process.exit(0));
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    console.error("notes: ignored malformed JSON");
    return;
  }
  if (message.id === undefined || message.id === null) {
    handleNotification(message);
    return;
  }
  try {
    const result = handle(message);
    send({ jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: Number.isInteger(error.code) ? error.code : -32603, message: error.message || "Внутренняя ошибка модуля" },
    });
  }
});

process.on("uncaughtException", (error) => {
  console.error("notes: uncaught", error);
});
