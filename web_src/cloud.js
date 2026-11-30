const projectUrl = 'https://tffsfzrshakxwjockjmp.supabase.co';
const publishableKey = 'sb_publishable_j-_bGAhYAejo2lmKpABNWQ_jKQaGx0N';
const metaKey = 'type2learn-cloud-meta-v1';
const offlineAccessKey = 'type2learn-offline-access-v1';

let client;
let userId;
let revision = 0;
let ready = false;
let dirty = false;
let timer;
let syncing = false;
let getState;
let applyState;
let hasProgress;
let onAccess;
let onSignedOut;
let generation = 0;
let clientLoading = false;
let retryBound = false;
let retryButtonBound = false;
let recoveryMode = false;

const $ = id => document.getElementById(id);
const snapshot = () => JSON.stringify(getState());
const canonical = value => JSON.stringify(value, (_, item) => {
  if (!item || Array.isArray(item) || typeof item !== 'object') return item;
  return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
});
const readMeta = () => {
  try { return JSON.parse(localStorage.getItem(metaKey)); } catch { return null; }
};
const saveMeta = updatedAt => {
  localStorage.setItem(metaKey, JSON.stringify({ userId, revision, updatedAt }));
  $('cloud-last-sync').textContent = '最后同步：' + timestamp(updatedAt);
};
const status = message => {
  $('cloud-status').textContent = message;
  $('auth-status').textContent = message;
};
const timestamp = value => new Date(value).toLocaleString('zh-CN');

async function loadRemote() {
  const { data, error } = await client.from('study_progress')
    .select('state, revision, updated_at').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

async function useRemote(row) {
  ready = false;
  dirty = false;
  revision = row.revision;
  await applyState(row.state);
  saveMeta(row.updated_at);
  ready = true;
  status('已恢复云端进度 · 上次同步 ' + timestamp(row.updated_at));
  onAccess();
}

async function createRemote() {
  const { data, error } = await client.from('study_progress')
    .insert({ user_id: userId, state: JSON.parse(snapshot()) })
    .select('revision, updated_at').single();
  if (error) throw error;
  revision = data.revision;
  ready = true;
  dirty = false;
  saveMeta(data.updated_at);
  status('本机进度已迁移至云端 · ' + timestamp(data.updated_at));
  onAccess();
}

async function resolveConflict(row) {
  if (!row) throw new Error('云端进度不存在，请重新登录后重试');
  ready = false;
  const uploadLocal = window.confirm('云端进度已在另一设备更新。确定使用本机进度覆盖云端？取消则加载云端进度。建议先导出本机备份。');
  if (uploadLocal) {
    revision = row.revision;
    ready = true;
    dirty = true;
    saveMeta(row.updated_at);
    queueCloudSync();
    onAccess();
  } else {
    await useRemote(row);
  }
}

async function restore(session) {
  const nextUser = session?.user;
  if (!nextUser) {
    recoveryMode = false;
    generation++;
    clearTimeout(timer);
    userId = null;
    ready = dirty = false;
    localStorage.removeItem(offlineAccessKey);
    $('cloud-login').hidden = false;
    $('auth-options').hidden = false;
    $('auth-recovery').hidden = true;
    $('cloud-account').hidden = true;
    $('cloud-last-sync').textContent = '最后同步：尚未同步';
    status('');
    onSignedOut();
    return;
  }
  if (recoveryMode) return;
  if (userId === nextUser.id && ready) return;
  const attempt = ++generation;
  clearTimeout(timer);
  userId = nextUser.id;
  localStorage.setItem(offlineAccessKey, nextUser.id);
  ready = false;
  $('cloud-login').hidden = true;
  $('cloud-account').hidden = false;
  $('cloud-user').textContent = nextUser.email ?? '已登录';
  status('正在检查云端进度…');
  try {
    const row = await loadRemote();
    if (attempt !== generation) return;
    if (!row) {
      await createRemote();
      return;
    }
    const local = canonical(getState());
    const remote = canonical(row.state);
    const meta = readMeta();
    if (local === remote || !hasProgress(getState())) {
      await useRemote(row);
    } else if (meta?.userId === userId && meta.revision === row.revision) {
      revision = row.revision;
      ready = dirty = true;
      queueCloudSync();
      onAccess();
    } else {
      await resolveConflict(row);
    }
  } catch (error) {
    if (attempt === generation) {
      status('云端读取失败：' + error.message + '。本机进度仍可使用。');
      onAccess();
    }
  }
}

async function syncCloud() {
  if (!ready || !dirty || syncing || !navigator.onLine) return;
  syncing = true;
  dirty = false;
  let failed = false;
  const attempt = generation;
  const local = JSON.parse(snapshot());
  status('正在同步…');
  try {
    const { data, error } = await client.from('study_progress')
      .update({ state: local, revision: revision + 1, updated_at: new Date().toISOString() })
      .eq('user_id', userId).eq('revision', revision)
      .select('revision, updated_at').maybeSingle();
    if (error) throw error;
    if (attempt !== generation) return;
    if (!data) {
      dirty = true;
      await resolveConflict(await loadRemote());
      return;
    }
    revision = data.revision;
    saveMeta(data.updated_at);
    status('已同步 · ' + timestamp(data.updated_at));
  } catch (error) {
    if (attempt === generation) {
      failed = true;
      dirty = true;
      status('同步失败：' + error.message + '。进度已保存在本机，可点击“立即同步”重试。');
    }
  } finally {
    syncing = false;
    if (!failed && ready && dirty && attempt === generation && navigator.onLine) queueCloudSync();
  }
}

export function queueCloudSync() {
  if (!ready) return;
  dirty = true;
  clearTimeout(timer);
  if (!navigator.onLine) {
    status('离线 · 更改已保存在本机，联网后将自动同步');
    return;
  }
  timer = setTimeout(syncCloud, 1800);
}

export function initCloud(options) {
  ({ getState, applyState, hasProgress, onAccess, onSignedOut } = options);
  if (!retryButtonBound) {
    retryButtonBound = true;
    $('auth-retry').addEventListener('click', () => initCloud(options));
  }
  const previous = readMeta();
  if (previous?.updatedAt) $('cloud-last-sync').textContent = '最后同步：' + timestamp(previous.updatedAt);
  if (!window.supabase?.createClient) {
    if (!retryBound) {
      retryBound = true;
      window.addEventListener('online', () => { if (!client) initCloud(options); });
    }
    if (clientLoading) return;
    clientLoading = true;
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
    script.onload = () => { clientLoading = false; initCloud(options); };
    script.onerror = () => {
      clientLoading = false;
      script.remove();
      $('auth-retry').hidden = false;
      if (!navigator.onLine && localStorage.getItem(offlineAccessKey)) {
        status('离线模式 · 已恢复本机学习进度，联网后将检查云端。');
        onAccess();
      } else {
        status('登录服务暂不可用。请检查网络连接后重试。');
      }
    };
    document.head.append(script);
    return;
  }
  $('auth-retry').hidden = true;
  $('auth-submit').disabled = false;
  $('auth-options').hidden = false;
  client = window.supabase.createClient(projectUrl, publishableKey);
  $('cloud-login').addEventListener('submit', async event => {
    event.preventDefault();
    status('正在登录…');
    const { error } = await client.auth.signInWithPassword({
      email: $('cloud-email').value.trim(),
      password: $('cloud-password').value,
    });
    if (error) status('登录失败：' + error.message);
  });
  $('auth-register').addEventListener('click', async () => {
    if (!$('cloud-login').reportValidity()) return;
    status('正在注册…');
    const { data, error } = await client.auth.signUp({
      email: $('cloud-email').value.trim(),
      password: $('cloud-password').value,
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) status('注册失败：' + error.message);
    else if (!data.session) status('请查看邮箱并完成一次账号确认，然后用密码登录。');
  });
  $('auth-forgot').addEventListener('click', async () => {
    if (!$('cloud-email').reportValidity()) return;
    const { error } = await client.auth.resetPasswordForEmail($('cloud-email').value.trim(), {
      redirectTo: location.origin + location.pathname,
    });
    status(error ? '发送失败：' + error.message : '如果该邮箱已注册，请打开收到的密码重设邮件。');
  });
  $('auth-magic-link').addEventListener('click', async () => {
    if (!$('cloud-email').reportValidity()) return;
    const { error } = await client.auth.signInWithOtp({
      email: $('cloud-email').value.trim(),
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    status(error ? '发送失败：' + error.message : '一次性登录邮件已发送。登录后可在设置中设置密码。');
  });
  $('auth-recovery').addEventListener('submit', async event => {
    event.preventDefault();
    const { error } = await client.auth.updateUser({ password: $('recovery-password').value });
    if (error) { status('设置密码失败：' + error.message); return; }
    $('recovery-password').value = '';
    $('auth-recovery').hidden = true;
    $('auth-options').hidden = false;
    recoveryMode = false;
    status('密码已更新，正在恢复学习进度…');
    const { data } = await client.auth.getSession();
    restore(data.session);
  });
  $('change-password').addEventListener('submit', async event => {
    event.preventDefault();
    const { error } = await client.auth.updateUser({ password: $('new-password').value });
    if (!error) $('new-password').value = '';
    status(error ? '设置密码失败：' + error.message : '登录密码已保存。');
  });
  $('cloud-logout').addEventListener('click', async () => {
    if (dirty) await syncCloud();
    if (dirty && !window.confirm('本机还有未同步的进度。仍要退出登录吗？')) return;
    const { error } = await client.auth.signOut();
    if (error) status('退出失败：' + error.message);
  });
  $('cloud-sync').addEventListener('click', () => {
    if (!ready) { restore({ user: { id: userId, email: $('cloud-user').textContent } }); return; }
    dirty = true;
    clearTimeout(timer);
    syncCloud();
  });
  window.addEventListener('online', () => {
    if (ready && dirty) syncCloud();
    else if (userId && !ready) client.auth.getSession().then(({ data }) => restore(data.session));
  });
  window.addEventListener('offline', () => { if (userId) status('离线 · 更改已保存在本机，联网后将自动同步'); });
  client.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      recoveryMode = true;
      generation++;
      ready = false;
      clearTimeout(timer);
      setTimeout(() => {
        onSignedOut();
        $('cloud-login').hidden = true;
        $('auth-options').hidden = true;
        $('auth-recovery').hidden = false;
        status('请输入新密码。');
      }, 0);
      return;
    }
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
      setTimeout(() => restore(session), 0);
    }
  });
}
