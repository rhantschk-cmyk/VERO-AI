(() => {
  'use strict';
  const API = 'https://magmastudios-vero-3-0-models.hf.space/api/chat';
  const KEY = 'vero-ai-chats-v1';
  const LIMITS = { Normal: 5, Lite: 20 };
  let chats = [],
    activeId = null,
    pending = false,
    requestToken = 0,
    storageOK = true,
    mode = 'Lite';
  const $ = (s) => document.querySelector(s),
    messages = $('#messages'),
    welcome = $('#welcome'),
    input = $('#message'),
    send = $('#send'),
    list = $('#chatList');
  const uid = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function notify(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3600);
  }
  function safeLoad() {
    try {
      mode = localStorage.getItem('vero-mode') === 'Normal' ? 'Normal' : 'Lite';
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed))
          chats = parsed.filter((c) => c && c.id && Array.isArray(c.messages));
      }
    } catch (e) {
      storageOK = false;
      notify('Local history is not available in this browser.');
    }
    if (!chats.length) createChat(false);
    activeId = chats[0]?.id;
  }
  function persist() {
    if (!storageOK) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(chats));
    } catch (e) {
      storageOK = false;
      notify(
        'Could not save your history. You can continue, but it will not be saved.',
      );
    }
  }
  function createChat(render = true) {
    const c = {
      id: uid(),
      title: 'New chat',
      model: 'VERO-Mini-V3',
      messages: [],
      created: Date.now(),
    };
    chats.unshift(c);
    activeId = c.id;
    persist();
    if (render) renderAll();
  }
  function current() {
    return chats.find((c) => c.id === activeId);
  }
  function renderList() {
    list.textContent = '';
    chats.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'chat-row' + (c.id === activeId ? ' active' : '');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      const title = document.createElement('span');
      title.className = 'chat-title';
      title.textContent = c.title || 'New chat';
      const del = document.createElement('button');
      del.className = 'delete-chat';
      del.title = 'Delete conversation';
      del.setAttribute('aria-label', 'Delete ' + title.textContent);
      del.textContent = '×';
      del.onclick = (e) => {
        e.stopPropagation();
        removeChat(c.id);
      };
      row.append(title, del);
      row.onclick = () => {
        if (!pending) {
          activeId = c.id;
          renderAll();
          $('#sidebar').classList.remove('open');
        }
      };
      row.onkeydown = (e) => {
        if (e.key === 'Enter') row.click();
      };
      list.append(row);
    });
  }
  function renderMessages() {
    const c = current();
    messages.textContent = '';
    welcome.style.display = c && c.messages.length ? 'none' : '';
    if (!c) return;
    c.messages.forEach((m) => addBubble(m.role, m.text));
  }
  function copyText(text, button) {
    const done = () => {
      button.textContent = 'Copied';
      button.classList.add('copied');
      setTimeout(() => {
        button.textContent = 'Copy';
        button.classList.remove('copied');
      }, 1600);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(done)
        .catch(() => fallbackCopy(text, button));
    } else fallbackCopy(text, button);
  }
  function fallbackCopy(text, button) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try {
      if (!document.execCommand('copy')) throw new Error('Copy failed');
      button.textContent = 'Copied';
      button.classList.add('copied');
      setTimeout(() => {
        button.textContent = 'Copy';
        button.classList.remove('copied');
      }, 1600);
    } catch (e) {
      notify('Copy is not available in this browser.');
    }
    area.remove();
  }
  function addBubble(role, text, typing = false) {
    const wrap = document.createElement('div');
    wrap.className = 'message ' + role;
    const av = document.createElement('div');
    av.className = 'msg-avatar';
    av.textContent = 'V';
    const content = document.createElement('div');
    content.className = 'message-content';
    const b = document.createElement('div');
    b.className = 'bubble';
    content.append(b);
    if (typing) {
      b.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    } else {
      b.textContent = text;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'copy-message';
      copy.textContent = 'Copy';
      copy.setAttribute('aria-label', 'Copy ' + role + ' message');
      copy.onclick = () => copyText(text, copy);
      content.append(copy);
    }
    if (role === 'assistant') wrap.append(av, content);
    else wrap.append(content);
    messages.append(wrap);
    return wrap;
  }
  function renderAll() {
    const c = current();
    $('#model').value = c?.model || 'VERO-Mini-V3';
    renderList();
    renderMessages();
    updateSparkWarning();
  }
  function removeChat(id) {
    if (pending) return;
    const c = chats.find((x) => x.id === id);
    if (!c) return;
    confirmModal(
      'Delete this conversation?',
      'It will be deleted only from this device. This cannot be undone.',
      () => {
        chats = chats.filter((x) => x.id !== id);
        if (!chats.length) createChat(false);
        activeId = chats[0].id;
        persist();
        renderAll();
      },
    );
  }
  function confirmModal(title, body, yes) {
    openModal(title, '<p>' + body + '</p>', [
      ['Cancel', '', closeModal],
      [
        'Delete',
        'danger',
        () => {
          yes();
          closeModal();
        },
      ],
    ]);
  }
  function openModal(title, html, buttons) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    const actions = $('#modalActions');
    actions.textContent = '';
    buttons.forEach(([txt, kind, fn]) => {
      const b = document.createElement('button');
      b.className = 'btn ' + kind;
      b.textContent = txt;
      b.onclick = fn;
      actions.append(b);
    });
    $('#modalBackdrop').classList.add('open');
  }
  function closeModal() {
    $('#modalBackdrop').classList.remove('open');
  }
  // The settings modal is assembled separately to keep all user-visible text safe.
  function showSettings() {
    openModal(
      'Settings and privacy',
      '<div class="setting-row"><div><b>Account</b><small>Guest · Hugging Face: coming soon</small></div><span class="locked">Coming soon</span></div><div class="setting-row"><div><b>Supabase</b><small>Not connected. Local history is not synced.</small></div><span class="locked">Disconnected</span></div><div class="setting-row"><div><b>Active mode</b><small>Lite/Normal · local prototype limit, not a quota, subscription, or service limit.</small></div><span id="settingsMode">Lite</span></div><div class="setting-row"><div><b>Max mode</b><small>In development. Unavailable; no payments.</small></div><span class="locked">Locked</span></div><p>History is saved only on this device and is not synced. Your current message is sent to the public endpoint after your consent; the service storage policies apply.</p>',
      [
        ['Close', '', closeModal],
        [
          'Clear local history',
          'danger',
          () => {
            closeModal();
            confirmModal(
              'Clear all history?',
              'All conversations on this device will be deleted.',
              () => {
                chats = [];
                createChat(false);
                persist();
                renderAll();
              },
            );
          },
        ],
      ],
    );
    $('#settingsMode').textContent = mode;
  }
  function consentThenSend(text) {
    openModal(
      'Before sending',
      '<p>To respond, VERO will send your current message to the public Hugging Face Space. Your local history is not synced or sent, but this message is sent remotely and may be subject to the service storage policies. Because the API receives only this message, the AI will not see earlier messages.</p><p>Do you want to continue?</p>',
      [
        ['Cancel', '', closeModal],
        [
          'Send message',
          'primary',
          () => {
            closeModal();
            sendMessage(text);
          },
        ],
      ],
    );
  }
  async function sendMessage(text) {
    const c = current();
    if (!c || pending) return;
    const userCount = c.messages.filter((m) => m.role === 'user').length;
    if (userCount >= LIMITS[mode]) {
      notify(
        'You have reached the local prototype limit (' +
          LIMITS[mode] +
          ' messages in ' +
          mode +
          ' mode). This is not a quota, subscription, or service limit.',
      );
      return;
    }
    if (!text.trim()) return;
    if (c.messages.length === 0) c.title = text.trim().slice(0, 38);
    c.messages.push({ role: 'user', text: text.trim() });
    persist();
    renderAll();
    input.value = '';
    updateComposer();
    pending = true;
    send.disabled = true;
    const token = ++requestToken;
    const loading = addBubble('assistant', '', true);
    const model = $('#model').value;
    c.model = model;
    persist();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text.trim(), model, search: false }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (token !== requestToken || current()?.id !== c.id) return;
      const answer = extractAnswer(data);
      if (!answer) throw new Error('Empty response');
      c.messages.push({ role: 'assistant', text: answer });
      loading.remove();
      persist();
      renderMessages();
    } catch (err) {
      if (token === requestToken && current()?.id === c.id) {
        loading.remove();
        const msg =
          err.name === 'AbortError'
            ? 'The response took too long (up to 180 seconds for queueing and GPU processing). Check your connection and try again.'
            : 'Could not get a response. Please try again.';
        addBubble('assistant', msg);
        notify(msg);
      }
    } finally {
      clearTimeout(timeout);
      if (token === requestToken) {
        pending = false;
        send.disabled = false;
      }
    }
  }
  function extractAnswer(d) {
    if (typeof d === 'string') return d;
    for (const k of [
      'response',
      'answer',
      'message',
      'text',
      'generated_text',
      'output',
    ])
      if (typeof d?.[k] === 'string') return d[k];
    if (Array.isArray(d)) {
      const x = d.find((v) => typeof v === 'string' || v?.text || v?.response);
      return typeof x === 'string' ? x : x?.text || x?.response || '';
    }
    return '';
  }
  $('#composer').onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    consentThenSend(text);
  };
  function updateComposer() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
    const count = $('#charCount');
    if (count)
      count.textContent = input.value.length.toLocaleString() + ' / 4,000';
  }
  input.oninput = updateComposer;
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  };
  $('#clearMessage').onclick = () => {
    input.value = '';
    updateComposer();
    input.focus();
  };
  document.querySelectorAll('[data-prompt]').forEach(
    (b) =>
      (b.onclick = () => {
        input.value = b.dataset.prompt;
        input.focus();
        input.dispatchEvent(new Event('input'));
      }),
  );
  $('#newChat').onclick = () => {
    if (!pending) {
      createChat();
      $('#sidebar').classList.remove('open');
    }
  };
  $('#settingsBtn').onclick = showSettings;
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
  $('#modalBackdrop').onclick = (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  };
  $('#mode').onchange = () => {
    mode = $('#mode').value;
    try {
      localStorage.setItem('vero-mode', mode);
    } catch (e) {}
    notify(
      'Mode ' +
        mode +
        ' enabled · local prototype limit: ' +
        LIMITS[mode] +
        ' messages.',
    );
  };
  $('#model').onchange = () => {
    const m = $('#model').value;
    const c = current();
    if (c) {
      c.model = m;
      persist();
    }
    updateSparkWarning();
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#modalBackdrop').classList.contains('open')) closeModal();
      else $('#sidebar').classList.remove('open');
    }
  });
  function updateSparkWarning() {
    const warning = $('#sparkWarning');
    if (warning)
      warning.classList.toggle(
        'visible',
        $('#model').value === 'VERO-Spark-Instruct',
      );
  }
  safeLoad();
  $('#mode').value = mode;
  updateComposer();
  renderAll();
})();
