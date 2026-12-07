import http from 'node:http';
import crypto from 'node:crypto';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderWizardHtml({ initialSnapshot, wizardToken }) {
  const bootstrapJson = JSON.stringify(initialSnapshot)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DB Studio v1.0.0 — Trình thiết lập lần đầu</title>
  <style>
    :root {
      --bg-canvas: #faf8f4;
      --bg-surface: #ffffff;
      --bg-subtle: #f2efe9;
      --text-primary: #1c1b18;
      --text-secondary: #5c584f;
      --border-default: #ded8cc;
      --border-strong: #bdb5a6;
      --accent: #1f4d3d;
      --accent-hover: #173a2e;
      --success-bg: #ecf6f1;
      --success-fg: #18583e;
      --success-border: #a9d5bf;
      --warning-bg: #fdf6e9;
      --warning-fg: #7a4b00;
      --warning-border: #e5c687;
      --error-bg: #fcedeb;
      --error-fg: #8c2219;
      --error-border: #dfb0ab;
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-serif: Georgia, "Times New Roman", serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg-canvas);
      color: var(--text-primary);
      font-family: var(--font-sans);
      line-height: 1.55;
      padding: 2rem 1rem 3rem;
    }
    .wrap {
      max-width: 820px;
      margin: 0 auto;
      display: grid;
      gap: 1.1rem;
    }
    .header {
      border-bottom: 1px solid var(--border-default);
      padding-bottom: 1rem;
    }
    .eyebrow {
      font-family: var(--font-mono);
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 0.3rem;
    }
    h1 {
      margin: 0 0 0.35rem;
      font-family: var(--font-serif);
      font-size: 1.65rem;
      font-weight: 600;
    }
    .subtitle {
      margin: 0;
      color: var(--text-secondary);
      font-size: 0.94rem;
    }
    .card {
      background: var(--bg-surface);
      border: 1px solid var(--border-default);
      border-radius: 6px;
      padding: 1.1rem 1.25rem;
      display: grid;
      gap: 0.85rem;
    }
    .section-label {
      font-family: var(--font-mono);
      font-size: 0.72rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary);
    }
    .check-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 0.65rem;
    }
    .check-item {
      border: 1px solid var(--border-default);
      border-radius: 4px;
      padding: 0.65rem 0.8rem;
      background: var(--bg-canvas);
      display: grid;
      gap: 0.2rem;
      font-size: 0.82rem;
    }
    .check-item strong { font-size: 0.88rem; }
    .badge {
      display: inline-flex;
      align-items: center;
      width: fit-content;
      padding: 0.12rem 0.45rem;
      border-radius: 3px;
      font-size: 0.74rem;
      font-weight: 600;
      border: 1px solid var(--border-default);
      background: var(--bg-subtle);
      color: var(--text-primary);
    }
    .badge--ok { background: var(--success-bg); color: var(--success-fg); border-color: var(--success-border); }
    .badge--warn { background: var(--warning-bg); color: var(--warning-fg); border-color: var(--warning-border); }
    .badge--err { background: var(--error-bg); color: var(--error-fg); border-color: var(--error-border); }
    .steps {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 0.45rem;
    }
    .step {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.55rem 0.75rem;
      border: 1px solid var(--border-default);
      border-radius: 4px;
      background: var(--bg-canvas);
      font-size: 0.86rem;
    }
    .step--running { border-color: var(--accent); background: #f2f7f4; }
    .step--done { border-color: var(--success-border); background: var(--success-bg); }
    .step--error { border-color: var(--error-border); background: var(--error-bg); }
    .step__meta { display: grid; gap: 0.15rem; }
    .step__detail { font-size: 0.78rem; color: var(--text-secondary); word-break: break-word; }
    .mono { font-family: var(--font-mono); font-size: 0.78rem; }
    .plan-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.82rem;
    }
    .plan-table th, .plan-table td {
      text-align: left;
      padding: 0.48rem 0.6rem;
      border-bottom: 1px solid var(--border-default);
      vertical-align: top;
    }
    .plan-table th { color: var(--text-secondary); font-weight: 600; background: var(--bg-subtle); }
    .notice {
      padding: 0.7rem 0.9rem;
      border-radius: 4px;
      border: 1px solid var(--border-default);
      font-size: 0.85rem;
      background: var(--bg-subtle);
    }
    .notice--ok { background: var(--success-bg); border-color: var(--success-border); color: var(--success-fg); }
    .notice--warn { background: var(--warning-bg); border-color: var(--warning-border); color: var(--warning-fg); }
    .notice--err { background: var(--error-bg); border-color: var(--error-border); color: var(--error-fg); }
    .actions {
      display: flex;
      gap: 0.65rem;
      flex-wrap: wrap;
      align-items: center;
    }
    button {
      font-family: inherit;
      font-size: 0.88rem;
      font-weight: 600;
      padding: 0.55rem 1.05rem;
      border-radius: 4px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface);
      color: var(--text-primary);
      cursor: pointer;
    }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    button.primary:hover:not(:disabled) { background: var(--accent-hover); }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    progress {
      width: 100%;
      height: 8px;
      accent-color: var(--accent);
    }
  </style>
</head>
<body>
  <main class="wrap">
    <header class="header">
      <div class="eyebrow">DB STUDIO v1.0.0 · ONE-CLICK SETUP</div>
      <h1>Thiết lập môi trường SQL &amp; Thực hành lần đầu</h1>
      <p class="subtitle">
        Tự động kiểm tra và thiết lập thành phần riêng cho DB Studio ngay trong thư mục người dùng — không cần quyền quản trị và không đụng tới MySQL sẵn có của bạn.
      </p>
    </header>

    <section class="card">
      <div class="section-label">Kiểm tra hệ thống &amp; thành phần cần thiết (Bước 1–3)</div>
      <div class="check-grid" id="env-grid"></div>
      <div id="plan-area"></div>
      <div class="notice">
        <strong>Cam kết cài đặt an toàn:</strong> Không thay đổi MySQL 3306 sẵn có, không sửa mật khẩu root, không chỉnh PATH hệ thống, không tắt tường lửa/Gatekeeper, không mở mạng LAN (chỉ dùng <code>127.0.0.1</code>), và hoạt động 100% offline sau khi hoàn tất.
      </div>
    </section>

    <section class="card">
      <div class="section-label">Quy trình thiết lập 9 bước</div>
      <progress id="overall-progress" max="9" value="1"></progress>
      <ol class="steps" id="steps-list"></ol>
      <div id="status-banner"></div>
      <div class="actions" id="actions-row">
        <button type="button" class="primary" id="btn-start">Xác nhận &amp; Bắt đầu thiết lập</button>
        <button type="button" id="btn-recheck">Kiểm tra lại hệ thống</button>
        <button type="button" id="btn-cancel">Hủy &amp; Dọn tệp tạm</button>
      </div>
    </section>
  </main>

  <script>
    const INITIAL = ${bootstrapJson};
    const WIZARD_TOKEN = ${JSON.stringify(wizardToken)};
    let state = INITIAL;

    function statusClass(s) {
      if (s === 'ready' || s === 'done') return 'badge--ok';
      if (s === 'error' || s === 'corrupted' || s === 'permission_denied' || s === 'incompatible') return 'badge--err';
      return 'badge--warn';
    }

    function escapeHtmlJs(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    }

    function render(next) {
      state = next;
      const env = state.env;
      const grid = document.getElementById('env-grid');
      const nodeBadge = '<span class="badge ' + statusClass(env.node.state) + '">' + escapeHtmlJs(env.node.state) + '</span>';
      const mysqlBadge = '<span class="badge ' + statusClass(env.mysql.state) + '">' + escapeHtmlJs(env.mysql.state) + '</span>';
      grid.innerHTML = [
        '<div class="check-item"><span class="mono">' + escapeHtmlJs(env.os + ' / ' + env.arch) + '</span><strong>Hệ điều hành &amp; Ổ đĩa</strong><span>Trống: ' + (env.freeDiskMb ?? '?') + ' MB</span></div>',
        '<div class="check-item">' + nodeBadge + '<strong>Node.js 24 LTS</strong><span>' + escapeHtmlJs(env.node.reason) + '</span></div>',
        '<div class="check-item">' + mysqlBadge + '<strong>MySQL Server 8.4</strong><span>' + escapeHtmlJs(env.mysql.reason) + '</span></div>',
        '<div class="check-item"><span class="badge ' + (env.systemMysql3306Active ? 'badge--warn' : 'badge--ok') + '">' + (env.systemMysql3306Active ? '3306 đang chạy (sẽ giữ nguyên)' : 'Cô lập cổng 33074–33089') + '</span><strong>Thư mục hồ sơ riêng</strong><span class="mono">' + escapeHtmlJs(env.userDataHome) + '</span></div>'
      ].join('');

      const planArea = document.getElementById('plan-area');
      if (state.plan && state.plan.downloads && state.plan.downloads.length > 0) {
        const rows = state.plan.downloads.map((d) =>
          '<tr><td><strong>' + escapeHtmlJs(d.label) + '</strong><br><span class="mono">v' + escapeHtmlJs(d.version) + ' (' + escapeHtmlJs(d.license) + ')</span></td>' +
          '<td class="mono">' + escapeHtmlJs(d.url) + '<br>SHA-256: ' + escapeHtmlJs(d.sha256.slice(0, 16)) + '…</td>' +
          '<td class="mono">' + Math.round(d.sizeBytes / (1024 * 1024)) + ' MB</td>' +
          '<td>Người dùng thường (không cần Admin/sudo)</td></tr>'
        ).join('');
        planArea.innerHTML = '<table class="plan-table"><thead><tr><th>Thành phần</th><th>Nguồn chính thức &amp; SHA-256</th><th>Dung lượng</th><th>Quyền</th></tr></thead><tbody>' + rows + '</tbody></table>';
      } else {
        planArea.innerHTML = '<div class="notice notice--ok">Không cần tải thêm gói từ internet. Sẽ xác minh khởi tạo môi trường MySQL riêng và kiểm tra chấm SQL mẫu.</div>';
      }

      const list = document.getElementById('steps-list');
      list.innerHTML = (state.steps || []).map((s) =>
        '<li class="step step--' + escapeHtmlJs(s.status) + '">' +
        '<div class="step__meta"><strong>Bước ' + s.step + ' — ' + escapeHtmlJs(s.title) + '</strong>' +
        (s.detail ? '<span class="step__detail">' + escapeHtmlJs(s.detail) + '</span>' : '') + '</div>' +
        '<span class="badge ' + statusClass(s.status) + '">' + escapeHtmlJs(s.statusText || s.status) + '</span></li>'
      ).join('');

      const doneCount = (state.steps || []).filter((s) => s.status === 'done').length;
      document.getElementById('overall-progress').value = Math.max(1, doneCount);

      const banner = document.getElementById('status-banner');
      if (state.error) {
        banner.innerHTML = '<div class="notice notice--err"><strong>Thiết lập tạm dừng:</strong> ' + escapeHtmlJs(state.error) + '</div>';
      } else if (state.completed) {
        banner.innerHTML = '<div class="notice notice--ok"><strong>Hoàn tất thiết lập &amp; kiểm thử SQL thực tế!</strong> Trình thiết lập đang mở DB Studio...</div>';
      } else {
        banner.innerHTML = '';
      }

      const btnStart = document.getElementById('btn-start');
      const btnRecheck = document.getElementById('btn-recheck');
      const btnCancel = document.getElementById('btn-cancel');
      btnStart.disabled = state.running || state.completed;
      btnStart.textContent = state.error ? 'Thử lại thiết lập' : (state.running ? 'Đang thiết lập...' : 'Xác nhận & Bắt đầu thiết lập');
      btnRecheck.disabled = state.running || state.completed;
      btnCancel.disabled = state.completed;
    }

    async function callApi(path) {
      const res = await fetch(path, {
        method: path.includes('/status') ? 'GET' : 'POST',
        headers: { 'X-DBStudio-Wizard-Token': WIZARD_TOKEN }
      });
      return res.json();
    }

    document.getElementById('btn-start').addEventListener('click', () => void callApi('/api/setup/start'));
    document.getElementById('btn-recheck').addEventListener('click', () => void callApi('/api/setup/recheck').then(render));
    document.getElementById('btn-cancel').addEventListener('click', () => void callApi('/api/setup/cancel').then(render));

    const es = new EventSource('/api/setup/events');
    es.onmessage = (ev) => {
      try { render(JSON.parse(ev.data)); } catch {}
    };
    render(INITIAL);
  </script>
</body>
</html>`;
}

export async function startSetupWizardServer({
  getSnapshot,
  onRecheck,
  onStart,
  onCancel,
}) {
  const wizardToken = crypto.randomBytes(12).toString('hex');
  const sseClients = new Set();

  function broadcast(snapshot) {
    const payload = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && pathname === '/') {
      const html = renderWizardHtml({ initialSnapshot: getSnapshot(), wizardToken });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/setup/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(getSnapshot())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (req.method === 'GET' && pathname === '/api/setup/status') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(getSnapshot()));
      return;
    }
    if (req.method === 'POST') {
      if (req.headers['x-dbstudio-wizard-token'] !== wizardToken) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid wizard token' }));
        return;
      }
      if (pathname === '/api/setup/recheck') {
        const snap = await onRecheck();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(snap));
        return;
      }
      if (pathname === '/api/setup/start') {
        void onStart();
        res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(getSnapshot()));
        return;
      }
      if (pathname === '/api/setup/cancel') {
        const snap = await onCancel();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(snap));
        return;
      }
    }
    res.writeHead(404).end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;

  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    wizardToken,
    broadcast,
    async close() {
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
