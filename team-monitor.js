#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// ─── Constants ──────────────────────────────────────────────────────────────────
const POLL_INTERVAL = 1500;
const DETECT_INTERVAL = 3000;
const MAX_LOG = 500;
const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const TEAMS_DIR = path.join(CLAUDE_DIR, 'teams');
const TASKS_DIR = path.join(CLAUDE_DIR, 'tasks');
const NO_COLOR = 'NO_COLOR' in process.env || process.env.TERM === 'dumb';

// ─── ANSI Helpers ───────────────────────────────────────────────────────────────
const C = NO_COLOR
  ? { reset:'', bold:'', dim:'', red:'', green:'', yellow:'', blue:'',
      magenta:'', cyan:'', white:'', gray:'', bgCyan:'', bgRed:'' }
  : { reset:'\x1b[0m', bold:'\x1b[1m', dim:'\x1b[2m',
      red:'\x1b[31m', green:'\x1b[32m', yellow:'\x1b[33m', blue:'\x1b[34m',
      magenta:'\x1b[35m', cyan:'\x1b[36m', white:'\x1b[37m', gray:'\x1b[90m',
      bgCyan:'\x1b[46m', bgRed:'\x1b[41m' };

const ESC = {
  cursorTo: (r, c) => `\x1b[${r};${c}H`,
  scrollRegion: (top, bot) => `\x1b[${top};${bot}r`,
  resetScroll: '\x1b[r',
  clearLine: '\x1b[2K',
  hideCursor: '\x1b[?25l',
  showCursor: '\x1b[?25h',
  clearScreen: '\x1b[2J',
};

// ─── Unicode Width ──────────────────────────────────────────────────────────────
function isWideChar(code) {
  return (
    (code >= 0x1100 && code <= 0x115F) || (code >= 0x2E80 && code <= 0x303E) ||
    (code >= 0x3040 && code <= 0x33BF) || (code >= 0x3400 && code <= 0x4DBF) ||
    (code >= 0x4E00 && code <= 0xA4CF) || (code >= 0xA960 && code <= 0xA97C) ||
    (code >= 0xAC00 && code <= 0xD7FF) || (code >= 0xF900 && code <= 0xFAFF) ||
    (code >= 0xFE30 && code <= 0xFE6F) || (code >= 0xFF01 && code <= 0xFF60) ||
    (code >= 0xFFE0 && code <= 0xFFE6) || (code >= 0x1F000 && code <= 0x1FAFF) ||
    (code >= 0x20000 && code <= 0x2FA1F)
  );
}

function stripAnsi(str) { return str.replace(/\x1b\[[0-9;]*m/g, ''); }

function strWidth(str) {
  let w = 0;
  for (const ch of stripAnsi(str)) {
    const code = ch.codePointAt(0);
    if (code < 32) continue;
    w += isWideChar(code) ? 2 : 1;
  }
  return w;
}

function padR(str, target) {
  const diff = target - strWidth(str);
  return diff > 0 ? str + ' '.repeat(diff) : str;
}

function truncStr(str, max) {
  if (max <= 0) return '';
  const clean = stripAnsi(str);
  let w = 0, out = '';
  for (const ch of clean) {
    const cw = isWideChar(ch.codePointAt(0)) ? 2 : 1;
    if (w + cw > max - 1) { out += '\u2026'; break; }
    out += ch; w += cw;
  }
  return out;
}

function nowTime() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map(n => String(n).padStart(2, '0')).join(':');
}

function fmtTime(ts) {
  if (!ts) return '--:--';
  try {
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '--:--';
    return [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
  } catch { return '--:--'; }
}

// ═════════════════════════════════════════════════════════════════════════════════
// TeamDataReader — File I/O with caching
// ═════════════════════════════════════════════════════════════════════════════════
class TeamDataReader {
  constructor() {
    this._cache = new Map();
  }

  _readJson(filePath, fallback = null) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      if (!raw) return fallback;
      const data = JSON.parse(raw);
      this._cache.set(filePath, data);
      if (this._cache.size > 100) {
        const oldest = this._cache.keys().next().value;
        this._cache.delete(oldest);
      }
      return data;
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      return this._cache.get(filePath) || fallback;
    }
  }

  findTeams() {
    try {
      if (!fs.existsSync(TEAMS_DIR)) return [];
      const entries = fs.readdirSync(TEAMS_DIR, { withFileTypes: true });
      const teams = [];
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const cp = path.join(TEAMS_DIR, entry.name, 'config.json');
          try {
            const st = fs.statSync(cp);
            teams.push({ name: entry.name, configPath: cp, mtime: st.mtimeMs });
          } catch { /* skip */ }
        }
        if (entry.isFile() && entry.name.endsWith('.json')) {
          const name = entry.name.replace(/\.json$/, '');
          const fp = path.join(TEAMS_DIR, entry.name);
          try {
            const st = fs.statSync(fp);
            teams.push({ name, configPath: fp, mtime: st.mtimeMs });
          } catch { /* skip */ }
        }
      }
      teams.sort((a, b) => b.mtime - a.mtime);
      return teams;
    } catch { return []; }
  }

  teamExists(teamName) {
    return fs.existsSync(path.join(TEAMS_DIR, teamName, 'config.json'))
        || fs.existsSync(path.join(TEAMS_DIR, teamName + '.json'));
  }

  readConfig(teamName) {
    const data = this._readJson(path.join(TEAMS_DIR, teamName, 'config.json'), null)
              || this._readJson(path.join(TEAMS_DIR, teamName + '.json'), null);
    if (!data) return { members: [] };
    if (Array.isArray(data)) return { members: data };
    return { members: data.members || [] };
  }

  readTasks(teamName) {
    const taskDir = path.join(TASKS_DIR, teamName);
    try {
      if (!fs.existsSync(taskDir)) return [];
      const files = fs.readdirSync(taskDir);
      const tasks = [];
      for (const f of files) {
        if (!/^\d+\.json$/.test(f)) continue;
        const t = this._readJson(path.join(taskDir, f));
        if (t && t.status !== 'deleted') tasks.push(t);
      }
      tasks.sort((a, b) => Number(a.id) - Number(b.id));
      return tasks;
    } catch { return []; }
  }

  readMessages(teamName) {
    const inboxDir = path.join(TEAMS_DIR, teamName, 'inboxes');
    try {
      if (!fs.existsSync(inboxDir)) return [];
      const files = fs.readdirSync(inboxDir).filter(f => f.endsWith('.json'));
      const all = [];
      for (const f of files) {
        const owner = f.replace(/\.json$/, '');
        const data = this._readJson(path.join(inboxDir, f), []);
        const msgs = Array.isArray(data) ? data : [];
        for (const m of msgs) all.push({ _to: owner, ...m });
      }
      all.sort((a, b) => {
        const ta = a.timestamp || a.created_at || a.time || '';
        const tb = b.timestamp || b.created_at || b.time || '';
        if (!ta && !tb) return 0;
        const da = new Date(ta).getTime() || 0;
        const db = new Date(tb).getTime() || 0;
        return da - db;
      });
      return all;
    } catch { return []; }
  }

  getCreatedAt(teamName) {
    for (const p of [
      path.join(TEAMS_DIR, teamName, 'config.json'),
      path.join(TEAMS_DIR, teamName + '.json'),
    ]) {
      try {
        const st = fs.statSync(p);
        return new Date(st.birthtimeMs || st.mtimeMs);
      } catch { /* next */ }
    }
    return null;
  }
}

// ═════════════════════════════════════════════════════════════════════════════════
// DashboardRenderer — Split-panel ANSI output
//   Top panel: fixed area (header + members + tasks) — redrawn each poll
//   Bottom panel: scroll region (activity log) — append-only, scrolls naturally
// ═════════════════════════════════════════════════════════════════════════════════
class DashboardRenderer {
  constructor() {
    this.cols = 80;
    this.rows = 24;
    this._splitRow = 1;        // row where log region starts (1-indexed)
    this._lastLogCount = 0;    // how many log entries we've already printed
    this._lastLayout = '';     // track layout changes to force redraw
  }

  _size() {
    this.cols = process.stdout.columns || 80;
    this.rows = process.stdout.rows || 24;
  }

  // Full clear + redraw (used on mode change / resize)
  fullRedraw(data) {
    this._size();
    this._lastLogCount = 0;
    process.stdout.write(ESC.resetScroll + ESC.clearScreen);

    if (data.mode === 'detecting') {
      this._drawDetecting(data);
      return;
    }

    const topLines = this._buildTopPanel(data);
    this._splitRow = topLines.length + 1; // +1 for separator

    // Draw top panel
    this._drawTop(topLines);

    // Draw separator
    const sepRow = this._splitRow;
    const w = Math.min(this.cols - 2, 60);
    process.stdout.write(
      ESC.cursorTo(sepRow, 1) + ESC.clearLine +
      `${C.bold}\uD83D\uDCAC Activity Log (${data.log.length})${C.reset}`
    );

    // Set scroll region: from separator+1 to rows-1 (leave last row for footer)
    const logTop = sepRow + 1;
    const logBot = this.rows - 1;
    process.stdout.write(ESC.scrollRegion(logTop, logBot));

    // Print all existing log entries into scroll region
    this._printLogEntries(data.log, 0, logTop, logBot);

    // Draw footer on last row (outside scroll region)
    this._drawFooter();
  }

  // Incremental update: redraw top, append only new log entries
  update(data) {
    this._size();

    if (data.mode === 'detecting') {
      this._drawDetecting(data);
      return;
    }

    const topLines = this._buildTopPanel(data);
    const newSplit = topLines.length + 1;

    // If layout changed (resize or member/task count change), full redraw
    const layoutKey = `${this.rows}:${this.cols}:${newSplit}`;
    if (layoutKey !== this._lastLayout) {
      this._lastLayout = layoutKey;
      this.fullRedraw(data);
      this._lastLayout = layoutKey;
      return;
    }

    // Redraw top panel (save/restore cursor around scroll region)
    process.stdout.write(ESC.resetScroll); // temporarily reset to write top
    this._drawTop(topLines);

    // Update log header count
    const sepRow = this._splitRow;
    process.stdout.write(
      ESC.cursorTo(sepRow, 1) + ESC.clearLine +
      `${C.bold}\uD83D\uDCAC Activity Log (${data.log.length})${C.reset}`
    );

    // Restore scroll region
    const logTop = sepRow + 1;
    const logBot = this.rows - 1;
    process.stdout.write(ESC.scrollRegion(logTop, logBot));

    // Append only new log entries
    const newCount = data.log.length;
    if (newCount > this._lastLogCount) {
      this._printLogEntries(data.log, this._lastLogCount, logTop, logBot);
    }

    // Update footer
    this._drawFooter();
  }

  // ─── Top Panel Builder ────────────────────────────────────────────────────
  _buildTopPanel(data) {
    const lines = [];
    // Header
    const w = Math.min(this.cols - 2, 60);
    const title = ` Team Monitor: ${data.teamName} `;
    lines.push(`${C.cyan}\u2554${'═'.repeat(w)}\u2557${C.reset}`);
    lines.push(`${C.cyan}\u2551${C.reset}${C.bold}${padR(title, w)}${C.reset}${C.cyan}\u2551${C.reset}`);
    if (data.createdAt) {
      const ct = ` Created: ${data.createdAt} `;
      lines.push(`${C.cyan}\u2551${C.reset}${C.dim}${padR(ct, w)}${C.reset}${C.cyan}\u2551${C.reset}`);
    }
    lines.push(`${C.cyan}\u255A${'═'.repeat(w)}\u255D${C.reset}`);
    lines.push('');

    // Members
    const members = data.members || [];
    const tasks = data.tasks || [];
    const dots = [C.blue, C.green, C.yellow, C.magenta, C.cyan, C.red];
    lines.push(`${C.bold}\uD83D\uDC65 Members (${members.length})${C.reset}`);
    if (!members.length) {
      lines.push(`  ${C.dim}(\uBA64\uBC84 \uC5C6\uC74C)${C.reset}`);
    } else {
      const activeMap = new Map();
      for (const t of tasks) {
        if (t.owner && t.status === 'in_progress')
          activeMap.set(t.owner, t.activeForm || t.subject || '');
      }
      const maxAct = Math.min(35, this.cols - 25);
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        const dot = `${dots[i % dots.length]}\u25CF${C.reset}`;
        const name = padR(m.name || 'unknown', 14);
        const act = activeMap.get(m.name);
        const status = act
          ? `${C.green}\uD83D\uDD04${C.reset} ${truncStr(act, maxAct)}`
          : `${C.dim}\u25CB \uB300\uAE30 \uC911${C.reset}`;
        lines.push(`  ${dot} ${name} ${status}`);
      }
    }
    lines.push('');

    // Tasks
    const done = tasks.filter(t => t.status === 'completed').length;
    lines.push(`${C.bold}\uD83D\uDCCB Tasks [${done}/${tasks.length}]${C.reset}`);
    if (!tasks.length) {
      lines.push(`  ${C.dim}(\uD0DC\uC2A4\uD06C \uC5C6\uC74C)${C.reset}`);
    } else {
      const maxSubj = Math.min(30, this.cols - 30);
      for (const t of tasks) {
        const blocked = t.blockedBy && t.blockedBy.length > 0;
        let icon, sc;
        switch (t.status) {
          case 'completed':  icon = '\u2705'; sc = C.green;  break;
          case 'in_progress': icon = '\uD83D\uDD04'; sc = C.blue;   break;
          default:
            if (blocked) { icon = '\uD83D\uDEAB'; sc = C.red; }
            else         { icon = '\u23F3'; sc = C.yellow; }
        }
        const subj = truncStr(t.subject || '(\uBB34\uC81C)', maxSubj);
        const owner = t.owner ? `[${t.owner}]` : '(unassigned)';
        const blk = (blocked && t.status !== 'completed')
          ? ` ${C.red}(blocked by ${t.blockedBy.map(b => '#'+b).join(', ')})${C.reset}` : '';
        lines.push(`  ${sc}#${t.id}${C.reset} ${icon} ${padR(subj, maxSubj + 2)} ${C.dim}${owner}${C.reset}${blk}`);
      }
    }
    lines.push('');
    return lines;
  }

  // ─── Draw helpers ─────────────────────────────────────────────────────────
  _drawTop(lines) {
    for (let i = 0; i < lines.length; i++) {
      const w = strWidth(lines[i]);
      const pad = w < this.cols ? ' '.repeat(this.cols - w) : '';
      process.stdout.write(ESC.cursorTo(i + 1, 1) + lines[i] + pad);
    }
  }

  _printLogEntries(log, fromIndex, logTop, logBot) {
    const maxText = Math.min(60, this.cols - 14);

    for (let i = fromIndex; i < log.length; i++) {
      const entry = log[i];
      const time = entry.time || '--:--';
      const text = truncStr(stripAnsi(entry.text || ''), maxText);
      const line = `  ${C.gray}[${time}]${C.reset} ${text}`;
      const w = strWidth(line);
      const pad = w < this.cols ? ' '.repeat(this.cols - w) : '';

      // Move to bottom of scroll region and write — triggers scroll
      process.stdout.write(ESC.cursorTo(logBot, 1) + '\n' + line + pad);
    }
    this._lastLogCount = log.length;
  }

  _drawFooter() {
    // Footer on absolute last row (outside scroll region)
    process.stdout.write(ESC.resetScroll);
    const time = nowTime();
    const w = Math.min(this.cols - 2, 60);
    const footer = `${C.dim}Last updated: ${time} | Ctrl+C to exit${C.reset}`;
    const fw = strWidth(footer);
    const pad = fw < this.cols ? ' '.repeat(this.cols - fw) : '';
    process.stdout.write(ESC.cursorTo(this.rows, 1) + footer + pad);
    // Restore scroll region
    const logTop = this._splitRow + 1;
    const logBot = this.rows - 1;
    if (logTop < logBot) process.stdout.write(ESC.scrollRegion(logTop, logBot));
  }

  _drawDetecting(data) {
    const d = '.'.repeat((data.tick || 0) % 4);
    const lines = [
      '',
      `${C.bold}${C.cyan}  Team Monitor${C.reset}`,
      `${C.gray}  ${'─'.repeat(Math.min(this.cols - 4, 50))}${C.reset}`,
      '',
      `  ${C.yellow}\u23F3 \uD300 \uAC10\uC9C0 \uB300\uAE30 \uC911${d}${C.reset}`,
      '',
      `  ${C.dim}~/.claude/teams/ \uB514\uB809\uD1A0\uB9AC\uB97C \uAC10\uC2DC\uD558\uACE0 \uC788\uC2B5\uB2C8\uB2E4.${C.reset}`,
      `  ${C.dim}Claude Code\uC5D0\uC11C TeamCreate\uB85C \uD300\uC744 \uC0DD\uC131\uD558\uBA74${C.reset}`,
      `  ${C.dim}\uC790\uB3D9\uC73C\uB85C \uBAA8\uB2C8\uD130\uB9C1\uC744 \uC2DC\uC791\uD569\uB2C8\uB2E4.${C.reset}`,
      '',
      `  ${C.gray}Ctrl+C\uB85C \uC885\uB8CC${C.reset}`,
    ];
    process.stdout.write(ESC.resetScroll);
    for (let i = 0; i < this.rows; i++) {
      const line = lines[i] || '';
      const w = strWidth(line);
      const pad = w < this.cols ? ' '.repeat(this.cols - w) : '';
      process.stdout.write(ESC.cursorTo(i + 1, 1) + line + pad);
    }
  }
}

// ═════════════════════════════════════════════════════════════════════════════════
// TeamMonitor — Main polling loop with accumulated activity log
// ═════════════════════════════════════════════════════════════════════════════════
class TeamMonitor {
  constructor(targetTeam) {
    this.targetTeam = targetTeam;
    this.reader = new TeamDataReader();
    this.renderer = new DashboardRenderer();
    this.mode = 'detecting';
    this.currentTeam = null;
    this.tick = 0;
    this._timer = null;

    // Accumulated activity log
    this._log = [];
    // State tracking for change detection
    this._prevTaskStates = new Map();  // id → status
    this._prevMemberNames = new Set();
    this._seenMsgKeys = new Set();
    this._isFirstPoll = true;
  }

  start() {
    process.stdout.write(ESC.hideCursor + ESC.clearScreen);

    const exit = () => {
      this.stop();
      process.stdout.write(ESC.resetScroll + ESC.showCursor + C.reset + '\n');
      process.exit(0);
    };
    process.on('SIGINT', exit);
    process.on('SIGTERM', exit);

    if (this.targetTeam && this.reader.teamExists(this.targetTeam)) {
      this._enterMonitoring(this.targetTeam);
    } else if (!this.targetTeam) {
      const teams = this.reader.findTeams();
      if (teams.length) this._enterMonitoring(teams[0].name);
    }

    this._poll();
    this._startTimer();
  }

  stop() {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }

  _startTimer() {
    if (this._timer) clearInterval(this._timer);
    const ms = this.mode === 'detecting' ? DETECT_INTERVAL : POLL_INTERVAL;
    this._timer = setInterval(() => this._poll(), ms);
  }

  _enterMonitoring(teamName) {
    this.mode = 'monitoring';
    this.currentTeam = teamName;
    this._log = [];
    this._prevTaskStates = new Map();
    this._prevMemberNames = new Set();
    this._seenMsgKeys = new Set();
    this._isFirstPoll = true;
    this._addLog(`\uD300 "${teamName}" \uBAA8\uB2C8\uD130\uB9C1 \uC2DC\uC791`);
    this._startTimer();
  }

  _enterDetecting() {
    this.mode = 'detecting';
    this.currentTeam = null;
    this._isFirstPoll = true;
    process.stdout.write(ESC.resetScroll + ESC.clearScreen);
    this._startTimer();
  }

  _addLog(text) {
    const time = nowTime();
    this._log.push({ time, text });
    if (this._log.length > MAX_LOG) this._log.shift();
  }

  _poll() {
    this.tick++;

    if (this.mode === 'monitoring') {
      if (!this.reader.teamExists(this.currentTeam)) {
        this.stop();
        process.stdout.write(ESC.resetScroll + ESC.showCursor + C.reset);
        console.log(`\n\uD300 "${this.currentTeam}" \uC885\uB8CC\uB428 \u2014 \uBAA8\uB2C8\uD130 \uC885\uB8CC`);
        process.exit(0);
      }
    }

    if (this.mode === 'detecting') {
      if (this.targetTeam) {
        if (this.reader.teamExists(this.targetTeam))
          this._enterMonitoring(this.targetTeam);
      } else {
        const teams = this.reader.findTeams();
        if (teams.length) this._enterMonitoring(teams[0].name);
      }
      if (this.mode === 'detecting') {
        this.renderer._drawDetecting({ tick: this.tick });
        return;
      }
    }

    if (this.mode === 'monitoring') {
      const data = this._collect();
      if (this._isFirstPoll) {
        this.renderer.fullRedraw(data);
        this._isFirstPoll = false;
        this.renderer._lastLayout = `${this.renderer.rows}:${this.renderer.cols}:${this.renderer._splitRow}`;
      } else {
        this.renderer.update(data);
      }
    }
  }

  _collect() {
    const config = this.reader.readConfig(this.currentTeam);
    const tasks = this.reader.readTasks(this.currentTeam);
    const messages = this.reader.readMessages(this.currentTeam);
    const members = config.members || [];

    // ─── Detect changes and generate log entries ────────────────────────────

    // New members
    for (const m of members) {
      if (!this._prevMemberNames.has(m.name)) {
        if (this._prevMemberNames.size > 0) // skip initial load
          this._addLog(`${C.green}+${C.reset} \uBA64\uBC84 ${C.cyan}${m.name}${C.reset} \uCC38\uAC00`);
      }
    }
    this._prevMemberNames = new Set(members.map(m => m.name));

    // Task status changes
    for (const t of tasks) {
      const prev = this._prevTaskStates.get(t.id);
      if (prev && prev !== t.status) {
        const label = `#${t.id} ${t.subject || ''}`;
        switch (t.status) {
          case 'in_progress':
            this._addLog(`${C.blue}\uD83D\uDD04${C.reset} ${label} ${C.dim}\u2190 ${t.owner || '?'}${C.reset}`);
            break;
          case 'completed':
            this._addLog(`${C.green}\u2705${C.reset} ${label} ${C.dim}\uC644\uB8CC${C.reset}`);
            break;
          case 'pending':
            if (t.blockedBy && t.blockedBy.length)
              this._addLog(`${C.red}\uD83D\uDEAB${C.reset} ${label} ${C.dim}blocked${C.reset}`);
            break;
        }
      } else if (!prev) {
        // New task appeared
        if (this._prevTaskStates.size > 0)
          this._addLog(`${C.yellow}\u23F3${C.reset} \uC0C8 \uD0DC\uC2A4\uD06C #${t.id} ${t.subject || ''}`);
      }
    }
    this._prevTaskStates = new Map(tasks.map(t => [t.id, t.status]));

    // New messages
    for (const m of messages) {
      const key = `${m.timestamp||m.created_at||''}:${m.sender||m.from||''}:${m._to||''}:${(m.summary||m.content||'').slice(0,30)}`;
      if (!this._seenMsgKeys.has(key)) {
        this._seenMsgKeys.add(key);
        if (this._seenMsgKeys.size > 500) this._seenMsgKeys.clear();
        const from = m.sender || m.from || '?';
        const to = m.recipient || m.to || m._to || '?';
        const text = m.summary || m.content || '';
        this._addLog(`${C.cyan}${from}${C.reset} \u2192 ${C.yellow}${to}${C.reset}: ${text}`);
      }
    }

    // Created at
    const created = this.reader.getCreatedAt(this.currentTeam);
    const createdAt = created
      ? `${created.getFullYear()}-${String(created.getMonth()+1).padStart(2,'0')}-${String(created.getDate()).padStart(2,'0')} ${String(created.getHours()).padStart(2,'0')}:${String(created.getMinutes()).padStart(2,'0')}`
      : '';

    return {
      mode: 'monitoring',
      teamName: this.currentTeam,
      createdAt,
      members,
      tasks,
      log: this._log,
    };
  }
}

// ─── Entry ──────────────────────────────────────────────────────────────────────
const monitor = new TeamMonitor(process.argv[2] || null);
monitor.start();
