import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as cheerio from "cheerio";
import nodemailer from "nodemailer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(__dirname, "data", "known-educations.json");
const BASE = "https://sojoong.kr/join/education/";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const noEmail = args.has("--no-email");

async function fetchHtml(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html" },
    redirect: "follow",
  });
  if (!res.ok) return null;
  return res.text();
}

function parseEducations(html) {
  const $ = cheerio.load(html);
  const items = [];
  $(".edu-box").each((_, el) => {
    const box = $(el);
    const link = box.find(".edu-img-div a").first().attr("href");
    if (!link) return;
    const title = box.find(".edu-content h3").first().text().trim();
    const status = box.find(".edu-content span").first().text().trim();
    const dateText = box.find(".edu-date span").first().text().trim();
    items.push({
      url: new URL(link, BASE).href,
      title: title || "(제목 없음)",
      status,
      dateText,
    });
  });
  return items;
}

async function fetchAllEducations() {
  const all = new Map();
  let page = 1;
  const maxPages = Number(process.env.EDU_WATCH_MAX_PAGES || 20);

  while (page <= maxPages) {
    const url = page === 1 ? BASE : `${BASE}page/${page}/`;
    const html = await fetchHtml(url);
    if (!html) break;
    const items = parseEducations(html);
    if (items.length === 0) break;
    for (const item of items) all.set(item.url, item);
    page += 1;
    await new Promise((r) => setTimeout(r, 400));
  }

  return [...all.values()];
}

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_PATH, "utf8");
    const data = JSON.parse(raw);
    return {
      urls: new Set(Array.isArray(data.urls) ? data.urls : []),
      updatedAt: data.updatedAt || null,
    };
  } catch {
    return { urls: new Set(), updatedAt: null };
  }
}

async function saveState(urls) {
  if (dryRun) return;
  await fs.mkdir(path.dirname(STATE_PATH), { recursive: true });
  await fs.writeFile(
    STATE_PATH,
    JSON.stringify(
      {
        urls: [...urls].sort(),
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    ),
    "utf8"
  );
}

function buildMailer() {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!host || !user || !pass) {
    return null;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });
}

async function sendNewCourseEmail(items) {
  if (noEmail) {
    console.log("--no-email: 메일을 보내지 않습니다.");
    return true;
  }

  const to = process.env.NOTIFY_EMAIL;
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  if (!to || !from) {
    console.error("NOTIFY_EMAIL 및 SMTP_FROM(또는 SMTP_USER)이 필요합니다.");
    return false;
  }

  const transporter = buildMailer();
  if (!transporter) {
    console.error("SMTP_HOST, SMTP_USER, SMTP_PASS를 .env에 설정하세요.");
    return false;
  }

  const lines = items.map(
    (it, i) =>
      `${i + 1}. ${it.title}\n   상태: ${it.status || "-"}\n   기간: ${it.dateText || "-"}\n   ${it.url}`
  );
  const subject = `[소중단 교육신청] 새 강의 ${items.length}건`;
  const text = `전남대 소프트웨어중심대학 교육신청 페이지에 새로 올라온 강의입니다.\n\n${lines.join("\n\n")}\n\n목록: ${BASE}`;

  if (dryRun) {
    console.log("[dry-run] 메일 미발송:\n", subject, "\n", text.slice(0, 500));
    return true;
  }

  try {
    await transporter.sendMail({ from, to, subject, text });
    console.log(`메일 발송 완료 → ${to}`);
    return true;
  } catch (e) {
    console.error("sendMail 실패:", e.message || e);
    return false;
  }
}

async function main() {
  console.log("소중단 교육 목록 조회 중…");
  const current = await fetchAllEducations();
  console.log(`총 ${current.length}개 강의 URL 수집 (페이지 순회)`);

  const state = await loadState();
  const known = state.urls;
  const byUrl = new Map(current.map((c) => [c.url, c]));

  const newItems = current.filter((c) => !known.has(c.url));
  const isFirstRun = known.size === 0;

  if (isFirstRun) {
    console.log(
      "첫 실행: 현재 목록을 기준선으로 저장합니다. 새 강의는 다음 실행부터 알림됩니다."
    );
    const next = new Set([...known, ...current.map((c) => c.url)]);
    await saveState(next);
    return;
  }

  if (newItems.length === 0) {
    console.log("새 강의 없음.");
    await saveState(new Set([...known, ...current.map((c) => c.url)]));
    return;
  }

  console.log(`새 강의 ${newItems.length}건:`, newItems.map((x) => x.title));

  const sent = await sendNewCourseEmail(newItems);
  if (!sent) {
    console.error(
      "메일 발송에 실패했거나 SMTP가 설정되지 않았습니다. 상태 파일은 갱신하지 않습니다. 다음 실행 시 다시 시도됩니다. (메일 없이 기록만 하려면 --no-email)"
    );
    process.exit(1);
  }

  const next = new Set([...known, ...current.map((c) => c.url)]);
  await saveState(next);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
