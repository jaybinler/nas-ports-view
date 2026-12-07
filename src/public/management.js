import { accessPorts, accessUrl, resolveAccess } from './access.js';

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const labels = { username: '用户名', password: '密码' };
const byId = id => document.getElementById(id);

/** Manages administrator state, browser-local access preferences and row dialogs. */
export function createManagement({ rerender, currentRow, rowAction }) {
  const dialog = byId('containerDialog');
  const sections = { access: 'accessFields', note: 'noteFields', credentials: 'credentialsFields', copy: 'copyFields' };
  const notice = byId('actionNotice');
  const dialogMessage = byId('dialogMessage');
  const login = byId('adminLogin');
  const logout = byId('adminLogout');
  const authDialog = byId('authDialog');
  const authInput = byId('authKey');
  const authMessage = byId('authMessage');
  const authSubmit = byId('authSubmit');
  const authCancel = byId('authCancel');
  const mode = byId('adminMode');
  const submit = byId('dialogSubmit');
  const note = byId('noteInput');
  const username = byId('usernameInput');
  const password = byId('passwordInput');
  const portInput = byId('accessPort');
  const protocolInput = byId('accessProtocol');
  const manual = byId('manualCopy');
  const preferences = new Map();
  let admin = false;
  let enabled = null;
  let settings = {};
  let settingsVersion = 0;
  let sessionVersion = 0;
  let expiryTimer;
  let editor = null;
  let copying = false;

  function show(message, error = false) {
    notice.textContent = message;
    notice.classList.toggle('action-error', error);
  }

  function preference(id) {
    if (!preferences.has(id)) {
      try { preferences.set(id, JSON.parse(localStorage.getItem(`npv-access-${id}`))); }
      catch { preferences.set(id, null); }
    }
    return preferences.get(id);
  }

  function setPreference(id, value) {
    preferences.set(id, value);
    try {
      localStorage.setItem(`npv-access-${id}`, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function setAdmin(authenticated, available = enabled, expiresInMs = 0) {
    if (admin !== authenticated) sessionVersion += 1;
    admin = authenticated;
    enabled = available;
    clearTimeout(expiryTimer);
    if (!admin) {
      settings = {};
      if (dialog.open && editor?.type !== 'access') dialog.close();
    } else {
      expiryTimer = setTimeout(() => {
        settingsVersion += 1;
        setAdmin(false);
        rerender();
        show('编辑会话已过期，请重新认证。');
      }, expiresInMs);
    }
    const nextMode = admin ? '编辑模式' : '查看模式';
    if (mode.textContent !== nextMode) mode.textContent = nextMode;
    login.hidden = admin;
    logout.hidden = !admin;
  }

  async function request(endpoint, { method = 'GET', data, signal } = {}) {
    const sessionAtRequest = sessionVersion;
    const response = await fetch(`/api/admin/${endpoint}`, {
      method, cache: 'no-store', signal: signal ?? AbortSignal.timeout(15000),
      headers: { 'X-NPV-Request': '1', ...(data && { 'Content-Type': 'application/json' }) },
      ...(data && { body: JSON.stringify(data) }),
    });
    if (!response.ok) {
      if (response.status === 401 && endpoint !== 'login') {
        if (sessionAtRequest === sessionVersion) {
          settingsVersion += 1;
          setAdmin(false);
          rerender();
        }
        throw new Error('请先进行认证。');
      }
      const result = await response.json().catch(() => null);
      throw new Error(result?.error || `操作失败（HTTP ${response.status}）。`);
    }
    return response.json();
  }

  async function refresh(signal) {
    const version = settingsVersion;
    try {
      const result = await request('settings', { signal });
      if (version !== settingsVersion) return;
      const updated = result.settings || {};
      const changed = admin !== result.authenticated || JSON.stringify(settings) !== JSON.stringify(updated);
      const ended = admin && !result.authenticated;
      settings = updated;
      setAdmin(result.authenticated === true, result.enabled === true, result.expiresInMs);
      if (changed) rerender();
      if (ended) show('编辑会话已结束，请重新认证。');
    } catch (error) {
      if (version !== settingsVersion || !admin) return;
      show(`无法更新管理员设置。${error.message}`, true);
    }
  }

  login.addEventListener('click', () => {
    if (enabled !== true) {
      show(enabled === false ? 'NAS 尚未配置 AUTH_KEY，当前为查看模式。' : '暂时无法确认认证配置，请重新扫描后重试。', true);
      return;
    }
    authInput.value = '';
    authMessage.textContent = '';
    authDialog.showModal();
    authInput.focus();
  });

  byId('authForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (authSubmit.disabled) return;
    const key = authInput.value;
    authInput.value = '';
    authInput.readOnly = authSubmit.disabled = authCancel.disabled = true;
    authMessage.textContent = '正在认证…';
    try {
      const result = await request('login', { method: 'POST', data: { key } });
      settingsVersion += 1;
      setAdmin(true, true, result.expiresInMs);
      rerender();
      authDialog.close();
      show('已进入编辑模式。');
      void refresh();
    } catch (error) {
      authMessage.textContent = error.message;
    } finally {
      authInput.readOnly = authSubmit.disabled = authCancel.disabled = false;
      if (authDialog.open) authInput.focus();
    }
  });

  authCancel.addEventListener('click', () => {
    authInput.value = '';
    authDialog.close();
  });
  authDialog.addEventListener('cancel', event => {
    if (authSubmit.disabled) event.preventDefault();
    else authInput.value = '';
  });
  authDialog.addEventListener('close', () => {
    if (authDialog.open) return;
    authInput.value = '';
    authMessage.textContent = '';
    (admin ? logout : login).focus();
  });

  logout.addEventListener('click', async () => {
    if (logout.disabled) return;
    logout.disabled = true;
    try {
      await request('logout', { method: 'POST' });
      settingsVersion += 1;
      setAdmin(false);
      rerender();
      login.focus();
      show('已退出编辑模式。');
    } catch (error) {
      show(error.message, true);
    } finally {
      logout.disabled = false;
    }
  });

  function view(container, hostIp) {
    const ports = accessPorts(container, hostIp);
    const target = resolveAccess(ports, preference(container.id));
    return {
      admin, settings: settings[container.id],
      access: {
        hostIp, available: ports.length > 0,
        url: target ? accessUrl(hostIp, target.port, target.protocol) : null,
      },
    };
  }

  function resetInputs() {
    for (const input of [note, username, password, manual]) input.value = '';
    note.setCustomValidity('');
    byId('manualCopyLabel').hidden = true;
  }

  function openEditor(type, container, hostIp, focus = type) {
    const id = container.id;
    resetInputs();
    editor = { type, id, focus };
    for (const [key, section] of Object.entries(sections)) byId(section).hidden = key !== type;
    byId('dialogTitle').textContent = { access: '访问设置', note: '编辑备注', credentials: '设置凭据', copy: '复制凭据' }[type];
    byId('dialogContainer').textContent = container.service || container.containerName || '未命名应用';
    dialogMessage.textContent = '';
    submit.textContent = { access: '打开并记住', note: '保存备注', credentials: '保存凭据', copy: '重试复制' }[type];
    updateBusy(false);
    if (type === 'access') {
      const ports = accessPorts(container, hostIp);
      const previous = preference(id);
      portInput.replaceChildren(...ports.map(port => new Option(`${port}/tcp`, port)));
      if (ports.includes(previous?.port)) portInput.value = previous.port;
      protocolInput.value = previous?.protocol === 'https' ? 'https' : 'http';
    }
    if (type === 'note') {
      note.value = settings[id]?.note || '';
      updateNoteCount();
    }
    if (type === 'credentials') {
      username.placeholder = settings[id]?.hasUsername ? '已保存，留空保留' : '';
      password.placeholder = settings[id]?.hasPassword ? '已保存，留空保留' : '';
    }
    dialog.showModal();
    ({ access: portInput, note, credentials: username, copy: submit })[type].focus();
  }

  function updateNoteCount() {
    const count = [...segmenter.segment(note.value)].length;
    byId('noteCount').textContent = `${count} / 20 字符`;
    note.setCustomValidity(count > 20 || note.value.length > 512 ? '备注最多 20 个字符。' : '');
  }

  function updateBusy(busy) {
    if (editor) editor.busy = busy;
    submit.disabled = busy;
    byId('clearCredentials').disabled = busy;
    byId('dialogCancel').disabled = busy;
    for (const input of [note, username, password]) input.readOnly = busy;
  }

  async function save(edit) {
    if (!editor || editor.busy) return;
    const { id } = editor;
    updateBusy(true);
    dialogMessage.textContent = '';
    try {
      const result = await request(`containers/${encodeURIComponent(id)}`, { method: 'PATCH', data: edit });
      settingsVersion += 1;
      if (admin) settings[id] = result;
      rerender();
      dialog.close();
      show('已保存。');
    } catch (error) {
      if (dialog.open) dialogMessage.textContent = error.message;
      else show(error.message, true);
    } finally {
      updateBusy(false);
    }
  }

  function legacyCopy(value) {
    const selection = document.createElement('textarea');
    selection.className = 'clipboard-buffer';
    selection.value = value;
    selection.readOnly = true;
    const active = document.activeElement;
    (dialog.open ? dialog : document.body).append(selection);
    try {
      selection.select();
      selection.setSelectionRange(0, value.length);
      return document.execCommand?.('copy') === true;
    } catch {
      return false;
    } finally {
      selection.remove();
      active?.focus({ preventScroll: true });
    }
  }

  async function copy(container, field) {
    if (copying || !admin) return;
    copying = true;
    show(`正在复制${labels[field]}…`);
    const sessionAtRequest = sessionVersion;
    const value = request(`containers/${encodeURIComponent(container.id)}/credential/${field}`).then(result => {
      if (sessionAtRequest !== sessionVersion) throw new Error('编辑会话已结束。');
      return result.value;
    });
    try {
      let write;
      // Start the clipboard request during the click so waiting for the NAS does not consume browser activation.
      if (navigator.clipboard?.write && typeof ClipboardItem === 'function') {
        const text = value.then(content => new Blob([content], { type: 'text/plain' }));
        void text.catch(() => {});
        write = Promise.resolve().then(() => navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]));
      }
      const [result, clipboard] = await Promise.allSettled([value, write]);
      if (result.status === 'rejected') throw result.reason;
      if (!admin) return;
      if ((write && clipboard.status === 'fulfilled') || legacyCopy(result.value)) {
        show(`已复制${labels[field]}。`);
      } else if (!dialog.open) {
        openEditor('copy', container, null, field);
        editor.copyValue = result.value;
        editor.copyLabel = labels[field];
        show('');
      } else {
        show('浏览器未能自动复制，请关闭当前窗口后重试。', true);
      }
    } catch (error) {
      show(error.message, true);
    } finally {
      copying = false;
    }
  }

  function handle(action, container, hostIp, focus) {
    if (action === 'access') openEditor(action, container, hostIp, focus);
    if (!admin) return;
    if (action === 'note' || action === 'credentials') openEditor(action, container, hostIp, focus);
    if (Object.hasOwn(labels, action)) void copy(container, action);
  }

  byId('containerForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (!editor || editor.busy) return;
    const { type, id, copyValue, copyLabel } = editor;
    if (type === 'access') {
      const { container, hostIp } = currentRow(id);
      const target = { port: Number(portInput.value), protocol: protocolInput.value };
      if (!container || !accessPorts(container, hostIp).includes(target.port)) {
        dialogMessage.textContent = '该端口已失效，请关闭窗口后重新选择。';
        return;
      }
      const url = accessUrl(hostIp, target.port, target.protocol);
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.click();
      const persisted = setPreference(id, target);
      rerender();
      dialog.close();
      show(persisted ? '' : '浏览器无法保存设置，当前页面仍会记住此端口。');
    }
    if (type === 'note') void save({ note: note.value });
    if (type === 'credentials') {
      const edit = {};
      if (username.value) edit.username = username.value;
      if (password.value) edit.password = password.value;
      if (Object.keys(edit).length) void save(edit);
      else dialogMessage.textContent = '请填写要更新的用户名或密码。';
    }
    if (type === 'copy') {
      updateBusy(true);
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(copyValue);
          copied = true;
        }
      } catch { /* 继续尝试兼容复制。 */ }
      if (copied || legacyCopy(copyValue)) {
        dialog.close();
        show(`已复制${copyLabel}。`);
      } else {
        dialogMessage.textContent = '浏览器拒绝自动复制，请显示内容后手动复制。';
      }
      updateBusy(false);
    }
  });

  note.addEventListener('input', updateNoteCount);
  byId('clearCredentials').addEventListener('click', () => {
    if (window.confirm('清空已保存的用户名和密码？')) void save({ username: '', password: '' });
  });
  byId('revealCopy').addEventListener('click', () => {
    byId('manualCopyLabel').hidden = false;
    manual.value = editor.copyValue;
    manual.focus();
    manual.select();
  });
  byId('dialogCancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (editor?.busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    const previous = editor;
    editor = null;
    resetInputs();
    if (previous) (rowAction(previous.id, previous.focus) || rowAction(previous.id, 'ip'))?.focus({ preventScroll: true });
  });

  return { handle, view, refresh };
}
