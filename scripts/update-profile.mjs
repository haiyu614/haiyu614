#!/usr/bin/env node
/**
 * Auto-generates:
 *   1. assets/oss-summary-light.svg
 *   2. assets/oss-summary-dark.svg
 *   3. The <!-- OSS_CONTRIBUTIONS:START --> ... <!-- OSS_CONTRIBUTIONS:END -->
 *      section in README.md
 *
 * Zero dependencies. Runs on Node.js 20+ with built-in fetch and GITHUB_TOKEN.
 *
 * Usage:
 *   node scripts/update-profile.mjs
 *   node scripts/update-profile.mjs --seed ./seed.json
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const README_PATH = path.join(ROOT_DIR, "README.md");
const ASSETS_DIR = path.join(ROOT_DIR, "assets");

const USERNAME = process.env.GITHUB_USERNAME || "haiyu614";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";

// Exclude non-engineering / courseware repositories from the OSS showcase.
// Self-owned repositories (author == owner) are excluded automatically.
const EXCLUDE_REPOS = new Set(
  (
    process.env.EXCLUDE_REPOS ||
    "sunshine-sutingjun/XMU-CS23-Learning-Resources"
  )
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);

const TOP_REPOS_IN_SVG = 8;
const MAX_MERGED_ROWS = 15;
const MAX_OPEN_ROWS = 20;

const START_MARKER = "<!-- OSS_CONTRIBUTIONS:START -->";
const END_MARKER = "<!-- OSS_CONTRIBUTIONS:END -->";

const THEMES = {
  light: {
    bg: "#ffffff",
    tileBg: "#f6f8fa",
    border: "#d0d7de",
    divider: "#d8dee4",
    track: "#eaeef2",
    text: "#1f2328",
    secondary: "#59636e",
    muted: "#6e7781",
    merged: "#8250df",
    open: "#1a7f37",
    repos: "#0969da",
    stars: "#9a6700",
  },
  dark: {
    bg: "#0d1117",
    tileBg: "#161b22",
    border: "#30363d",
    divider: "#21262d",
    track: "#21262d",
    text: "#e6edf3",
    secondary: "#8b949e",
    muted: "#7d8590",
    merged: "#a371f7",
    open: "#3fb950",
    repos: "#58a6ff",
    stars: "#d29922",
  },
};

function githubHeaders() {
  const headers = {
    "User-Agent": `${USERNAME}-profile-updater`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  }
  return headers;
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} for ${url}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function searchAllPRs(query) {
  const items = [];
  for (let page = 1; page <= 3; page++) {
    const url = `https://api.github.com/search/issues?q=${encodeURIComponent(
      query
    )}&sort=updated&order=desc&per_page=100&page=${page}`;
    const data = await fetchJson(url, githubHeaders());
    items.push(...(data.items || []));
    if (!data.items || data.items.length < 100 || items.length >= data.total_count) {
      break;
    }
  }
  return items;
}

function parseShorthandCount(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val !== "string") return null;
  const cleaned = val.trim().toLowerCase().replace(/,/g, "");
  const match = cleaned.match(/^([\d.]+)\s*([km])?$/);
  if (!match) return null;
  const num = parseFloat(match[1]);
  const suffix = match[2];
  if (suffix === "k") return Math.round(num * 1000);
  if (suffix === "m") return Math.round(num * 1000000);
  return Math.round(num);
}

async function fetchRepoStars(fullName) {
  try {
    const repo = await fetchJson(
      `https://api.github.com/repos/${fullName}`,
      githubHeaders()
    );
    return typeof repo.stargazers_count === "number"
      ? repo.stargazers_count
      : null;
  } catch {
    // Fallback to Shields.io JSON endpoint if unauthenticated REST API hits rate limits
    try {
      const badge = await fetchJson(
        `https://img.shields.io/github/stars/${fullName}.json`
      );
      return parseShorthandCount(badge.value || badge.message);
    } catch {
      return null;
    }
  }
}

function repoFromApiUrl(repositoryUrl) {
  return String(repositoryUrl || "").replace(/^https:\/\/api\.github\.com\/repos\//, "");
}

function isIncludedRepo(fullName) {
  if (!fullName || !fullName.includes("/")) return false;
  const lower = fullName.toLowerCase();
  const [owner] = lower.split("/");
  if (owner === USERNAME.toLowerCase()) return false;
  if (EXCLUDE_REPOS.has(lower)) return false;
  return true;
}

function normalizePR(item, status) {
  const repo = item.repo || repoFromApiUrl(item.repository_url);
  const mergedAt = item.merged_at || item.pull_request?.merged_at || item.closed_at || null;
  return {
    repo,
    number: item.number,
    title: String(item.title || "").trim(),
    url: item.html_url || item.url,
    status,
    date: (status === "merged" ? mergedAt : item.created_at || "").slice(0, 10),
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeMarkdownCell(str) {
  return String(str)
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function truncate(str, maxLen) {
  const s = String(str || "");
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function formatStars(count) {
  if (count === null || count === undefined || !Number.isFinite(count)) return "";
  if (count >= 100000) return `${Math.round(count / 1000)}k`;
  if (count >= 1000) {
    const k = count / 1000;
    return `${k >= 10 ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(count);
}

function renderSvg(themeName, summary, updatedDate) {
  const t = THEMES[themeName];
  const rows = summary.repos.slice(0, TOP_REPOS_IN_SVG);
  const rowPitch = 32;
  const rowsStartY = 188;
  const height =
    rows.length > 0 ? rowsStartY + (rows.length - 1) * rowPitch + 28 : 200;

  const fontSans =
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
  const fontMono =
    "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace";

  const hasStars = summary.totalStars > 0;
  const kpis = [
    {
      label: "Merged PRs",
      value: String(summary.mergedCount),
      color: t.merged,
      // Git Merge icon (16x16 Octicon path)
      icon: "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z",
    },
    {
      label: "Open / In Review",
      value: String(summary.openCount),
      color: t.open,
      // Git Pull Request icon
      icon: "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
    },
    {
      label: "OSS Projects",
      value: String(summary.repoCount),
      color: t.repos,
      // Repo icon
      icon: "M2 2.5A2.5 2.5 0 0 1 4.5 0h8.75a.75.75 0 0 1 .75.75v12.5a.75.75 0 0 1-.75.75h-2.5a.75.75 0 0 1 0-1.5h1.75v-2h-8a1 1 0 0 0-.714 1.7.75.75 0 1 1-1.072 1.05A2.495 2.495 0 0 1 2 11.5Zm10.5-1h-8a1 1 0 0 0-1 1v6.708A2.486 2.486 0 0 1 4.5 9h8ZM5 12.25a.25.25 0 0 1 .25-.25h3.5a.25.25 0 0 1 .25.25v3.25a.25.25 0 0 1-.4.2l-1.45-1.087a.249.249 0 0 0-.3 0L5.4 15.7a.25.25 0 0 1-.4-.2Z",
    },
    {
      label: hasStars ? "Upstream Stars" : "Total External PRs",
      value: hasStars
        ? `${formatStars(summary.totalStars)}+`
        : String(summary.mergedCount + summary.openCount),
      color: t.stars,
      // Star icon
      icon: "M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z",
    },
  ];

  const kpiSvg = kpis
    .map((k, idx) => {
      const x = 28 + idx * 199;
      const y = 54;
      const w = 187;
      const h = 68;
      return `
  <g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${t.tileBg}" stroke="${t.divider}" stroke-width="1" />
    <g transform="translate(${x + 14}, ${y + 15}) scale(0.95)">
      <path fill-rule="evenodd" d="${k.icon}" fill="${k.color}" />
    </g>
    <text x="${x + 36}" y="${y + 27}" font-family="${fontSans}" font-size="12" font-weight="500" fill="${t.secondary}">${escapeXml(k.label)}</text>
    <text x="${x + 14}" y="${y + 54}" font-family="${fontMono}" font-size="22" font-weight="700" fill="${t.text}">${escapeXml(k.value)}</text>
  </g>`;
    })
    .join("");

  const maxTotal = Math.max(1, ...rows.map((r) => r.merged + r.open));
  const barX = 376;
  const barMaxW = 276;

  const rowsSvg = rows
    .map((r, idx) => {
      const y = rowsStartY + idx * rowPitch;
      const total = r.merged + r.open;
      const scaledW = Math.max(14, Math.round((total / maxTotal) * barMaxW));
      const gap = r.merged > 0 && r.open > 0 ? 3 : 0;
      const usableW = scaledW - gap;
      let mergedW = r.merged > 0 ? Math.max(8, Math.round((r.merged / total) * usableW)) : 0;
      let openW = r.open > 0 ? Math.max(8, usableW - mergedW) : 0;
      if (mergedW + openW + gap > barMaxW) {
        const overflow = mergedW + openW + gap - barMaxW;
        if (openW > mergedW) openW = Math.max(6, openW - overflow);
        else mergedW = Math.max(6, mergedW - overflow);
      }

      const starStr = r.stars !== null ? `★ ${formatStars(r.stars)}` : "";

      const statusParts = [];
      if (r.merged > 0) {
        statusParts.push(`<tspan fill="${t.merged}" font-weight="600">${r.merged} merged</tspan>`);
      }
      if (r.open > 0) {
        if (statusParts.length > 0) {
          statusParts.push(`<tspan fill="${t.muted}"> · </tspan>`);
        }
        statusParts.push(`<tspan fill="${t.open}" font-weight="600">${r.open} open</tspan>`);
      }

      const barRects = [
        `<rect x="${barX}" y="${y - 9}" width="${barMaxW}" height="10" rx="5" fill="${t.track}" />`,
      ];
      if (mergedW > 0) {
        barRects.push(
          `<rect x="${barX}" y="${y - 9}" width="${mergedW}" height="10" rx="5" fill="${t.merged}" />`
        );
      }
      if (openW > 0) {
        barRects.push(
          `<rect x="${barX + mergedW + gap}" y="${y - 9}" width="${openW}" height="10" rx="5" fill="${t.open}" />`
        );
      }

      return `
  <g>
    <text x="28" y="${y}" font-family="${fontSans}" font-size="13" font-weight="500" fill="${t.text}">${escapeXml(truncate(r.repo, 30))}</text>
    <text x="360" y="${y}" text-anchor="end" font-family="${fontMono}" font-size="11.5" fill="${t.muted}">${escapeXml(starStr)}</text>
    ${barRects.join("\n    ")}
    <text x="812" y="${y}" text-anchor="end" font-family="${fontMono}" font-size="11.5">${statusParts.join("")}</text>
  </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="${height}" viewBox="0 0 840 ${height}" role="img" aria-label="Open Source Contributions for ${escapeXml(USERNAME)}">
  <rect x="0.5" y="0.5" width="839" height="${height - 1}" rx="12" fill="${t.bg}" stroke="${t.border}" stroke-width="1" />

  <!-- Header -->
  <text x="28" y="34" font-family="${fontSans}" font-size="16" font-weight="600" fill="${t.text}">Open Source Contributions</text>
  <text x="252" y="34" font-family="${fontMono}" font-size="12" fill="${t.muted}">@${escapeXml(USERNAME)} · external repos</text>
  <text x="812" y="34" text-anchor="end" font-family="${fontMono}" font-size="11.5" fill="${t.muted}">Updated ${escapeXml(updatedDate)}</text>

  <!-- KPI Tiles -->
  ${kpiSvg}

  <line x1="28" y1="140" x2="812" y2="140" stroke="${t.divider}" stroke-width="1" />

  <!-- Breakdown Header & Legend -->
  <text x="28" y="164" font-family="${fontSans}" font-size="12.5" font-weight="600" fill="${t.secondary}">Top Contributed Repositories</text>
  <circle cx="702" cy="160" r="4" fill="${t.merged}" />
  <text x="711" y="164" font-family="${fontSans}" font-size="11.5" fill="${t.secondary}">Merged</text>
  <circle cx="771" cy="160" r="4" fill="${t.open}" />
  <text x="780" y="164" font-family="${fontSans}" font-size="11.5" fill="${t.secondary}">Open</text>

  <!-- Repository Rows -->
  ${rowsSvg}
</svg>
`;
}

function renderMarkdownSection(summary) {
  const lines = [];

  lines.push(`<div align="center">`);
  lines.push(`  <picture>`);
  lines.push(`    <source media="(prefers-color-scheme: dark)" srcset="./assets/oss-summary-dark.svg" />`);
  lines.push(`    <source media="(prefers-color-scheme: light)" srcset="./assets/oss-summary-light.svg" />`);
  lines.push(`    <img alt="Open Source Contributions Summary" src="./assets/oss-summary-light.svg" />`);
  lines.push(`  </picture>`);
  lines.push(`</div>`);
  lines.push("");

  // Merged PRs table
  lines.push(`#### ✅ Merged Pull Requests (${summary.mergedCount})`);
  lines.push("");
  if (summary.mergedPRs.length === 0) {
    lines.push("_No external merged pull requests found yet._");
  } else {
    lines.push("| Repository | PR | Summary | Merged |");
    lines.push("| :--- | :---: | :--- | :---: |");
    for (const pr of summary.mergedPRs.slice(0, MAX_MERGED_ROWS)) {
      const stars = summary.starsByRepo.get(pr.repo);
      const starBadge = stars !== null && stars !== undefined ? ` \`★ ${formatStars(stars)}\`` : "";
      const repoLink = `[**${pr.repo}**](https://github.com/${pr.repo})${starBadge}`;
      const prLink = `[#${pr.number}](${pr.url})`;
      const title = escapeMarkdownCell(truncate(pr.title, 110));
      lines.push(`| ${repoLink} | ${prLink} | ${title} | ${pr.date || "-"} |`);
    }
  }
  lines.push("");

  // Open / In-Review PRs inside a clean collapsible section
  if (summary.openPRs.length > 0) {
    const openRepoCount = new Set(summary.openPRs.map((p) => p.repo)).size;
    lines.push(`<details>`);
    lines.push(
      `<summary><strong>🔄 Active / In-Review Pull Requests (${summary.openCount} PRs across ${openRepoCount} repos)</strong></summary>`
    );
    lines.push("");
    lines.push("| Repository | PR | Summary | Opened |");
    lines.push("| :--- | :---: | :--- | :---: |");
    for (const pr of summary.openPRs.slice(0, MAX_OPEN_ROWS)) {
      const stars = summary.starsByRepo.get(pr.repo);
      const starBadge = stars !== null && stars !== undefined ? ` \`★ ${formatStars(stars)}\`` : "";
      const repoLink = `[**${pr.repo}**](https://github.com/${pr.repo})${starBadge}`;
      const prLink = `[#${pr.number}](${pr.url})`;
      const title = escapeMarkdownCell(truncate(pr.title, 110));
      lines.push(`| ${repoLink} | ${prLink} | ${title} | ${pr.date || "-"} |`);
    }
    lines.push("");
    lines.push(`</details>`);
    lines.push("");
  }

  const mergedQuery = `https://github.com/pulls?q=is%3Apr+author%3A${USERNAME}+is%3Amerged+-user%3A${USERNAME}`;
  const openQuery = `https://github.com/pulls?q=is%3Apr+author%3A${USERNAME}+is%3Aopen+-user%3A${USERNAME}`;
  lines.push(
    `<sub><a href="${mergedQuery}">All Merged PRs ↗</a> · <a href="${openQuery}">All Open PRs ↗</a> · Auto-updated daily via GitHub Actions</sub>`
  );

  return lines.join("\n");
}

function buildSummary(mergedPRs, openPRs, starsByRepo) {
  const repoMap = new Map();

  for (const pr of mergedPRs) {
    if (!repoMap.has(pr.repo)) {
      repoMap.set(pr.repo, { repo: pr.repo, merged: 0, open: 0, stars: starsByRepo.get(pr.repo) ?? null });
    }
    repoMap.get(pr.repo).merged += 1;
  }

  for (const pr of openPRs) {
    if (!repoMap.has(pr.repo)) {
      repoMap.set(pr.repo, { repo: pr.repo, merged: 0, open: 0, stars: starsByRepo.get(pr.repo) ?? null });
    }
    repoMap.get(pr.repo).open += 1;
  }

  // Sort: repos with merged PRs first, then by stars desc, then by total PRs desc
  const repos = Array.from(repoMap.values()).sort((a, b) => {
    const aHasMerged = a.merged > 0 ? 1 : 0;
    const bHasMerged = b.merged > 0 ? 1 : 0;
    if (aHasMerged !== bHasMerged) return bHasMerged - aHasMerged;
    if ((b.stars ?? -1) !== (a.stars ?? -1)) return (b.stars ?? -1) - (a.stars ?? -1);
    return b.merged + b.open - (a.merged + a.open);
  });

  // Sort PR lists: merged by date desc; open by repo stars desc then date desc
  mergedPRs.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  openPRs.sort((a, b) => {
    const sa = starsByRepo.get(a.repo) ?? -1;
    const sb = starsByRepo.get(b.repo) ?? -1;
    if (sb !== sa) return sb - sa;
    return (b.date || "").localeCompare(a.date || "");
  });

  let totalStars = 0;
  for (const r of repos) {
    if (typeof r.stars === "number") totalStars += r.stars;
  }

  return {
    mergedCount: mergedPRs.length,
    openCount: openPRs.length,
    repoCount: repos.length,
    totalStars,
    repos,
    mergedPRs,
    openPRs,
    starsByRepo,
  };
}

async function loadData() {
  const seedIdx = process.argv.indexOf("--seed");
  if (seedIdx !== -1 && process.argv[seedIdx + 1]) {
    const raw = JSON.parse(fs.readFileSync(process.argv[seedIdx + 1], "utf8"));
    const mergedPRs = (raw.mergedPRs || [])
      .map((p) => normalizePR(p, "merged"))
      .filter((p) => isIncludedRepo(p.repo));
    const openPRs = (raw.openPRs || [])
      .map((p) => normalizePR(p, "open"))
      .filter((p) => isIncludedRepo(p.repo));
    const starsByRepo = new Map(Object.entries(raw.stars || {}));
    return { mergedPRs, openPRs, starsByRepo };
  }

  const [rawMerged, rawOpen] = await Promise.all([
    searchAllPRs(`type:pr author:${USERNAME} is:merged -user:${USERNAME}`),
    searchAllPRs(`type:pr author:${USERNAME} is:open -user:${USERNAME}`),
  ]);

  const mergedPRs = rawMerged
    .map((p) => normalizePR(p, "merged"))
    .filter((p) => isIncludedRepo(p.repo));
  const openPRs = rawOpen
    .map((p) => normalizePR(p, "open"))
    .filter((p) => isIncludedRepo(p.repo));

  const uniqueRepos = Array.from(
    new Set([...mergedPRs.map((p) => p.repo), ...openPRs.map((p) => p.repo)])
  );

  const starsByRepo = new Map();
  await Promise.all(
    uniqueRepos.map(async (fullName) => {
      const stars = await fetchRepoStars(fullName);
      starsByRepo.set(fullName, stars);
    })
  );

  return { mergedPRs, openPRs, starsByRepo };
}

async function main() {
  const { mergedPRs, openPRs, starsByRepo } = await loadData();
  const summary = buildSummary(mergedPRs, openPRs, starsByRepo);
  const updatedDate = new Date().toISOString().slice(0, 10);

  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(ASSETS_DIR, "oss-summary-light.svg"),
    renderSvg("light", summary, updatedDate),
    "utf8"
  );
  fs.writeFileSync(
    path.join(ASSETS_DIR, "oss-summary-dark.svg"),
    renderSvg("dark", summary, updatedDate),
    "utf8"
  );

  const readme = fs.readFileSync(README_PATH, "utf8");
  const startIdx = readme.indexOf(START_MARKER);
  const endIdx = readme.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error(`Could not find ${START_MARKER} ... ${END_MARKER} in README.md`);
  }

  const section = renderMarkdownSection(summary);
  const updatedReadme =
    readme.slice(0, startIdx + START_MARKER.length) +
    "\n" +
    section +
    "\n" +
    readme.slice(endIdx);

  fs.writeFileSync(README_PATH, updatedReadme, "utf8");
  console.log(
    `Updated profile for @${USERNAME}: ${summary.mergedCount} merged PRs, ${summary.openCount} open PRs across ${summary.repoCount} repos.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
