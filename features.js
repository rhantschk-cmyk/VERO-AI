(() => {
  'use strict';

  const IMAGE_API = 'https://magmastudios-vero-3-0-models.hf.space/api/image';
  const AGENT_API = 'https://magmastudios-ai-desk-agent.hf.space/gradio_api/call/chat_fn';
  const IMAGE_TIMEOUT = 120000;
  const AGENT_TIMEOUT = 300000;
  const $ = (selector, root = document) => root.querySelector(selector);
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  let activeFeature = 'chat';
  let imageBusy = false;
  let agentBusy = false;
  let imageRequest = 0;
  let agentRequest = 0;
  let featureModal;

  function init() {
    const sidebar = $('#sidebar');
    const main = $('.main');
    if (!sidebar || !main) return;

    injectNavigation(sidebar);
    injectPanels(main);
    injectFeatureModal();
    bindNavigation();
    bindImageFeature();
    bindAgentFeature();
    setFeature('chat');
  }

  function injectNavigation(sidebar) {
    if ($('#vero-feature-nav')) return;
    const nav = create('nav', 'feature-nav');
    nav.id = 'vero-feature-nav';
    nav.setAttribute('aria-label', 'Workspace sections');
    [['chat', 'Chat'], ['images', 'Images'], ['agents', 'Agents']].forEach(([id, label]) => {
      const button = create('button', 'feature-nav-button', label);
      button.type = 'button';
      button.dataset.feature = id;
      button.setAttribute('aria-controls', id === 'chat' ? 'workspace' : `vero-${id}-panel`);
      button.setAttribute('aria-pressed', id === 'chat' ? 'true' : 'false');
      nav.append(button);
    });
    const anchor = $('#newChat');
    if (anchor) anchor.insertAdjacentElement('afterend', nav);
    else sidebar.prepend(nav);
  }

  function injectPanels(main) {
    if (!$('#vero-images-panel')) {
      const images = create('section', 'feature-panel feature-panel-images');
      images.id = 'vero-images-panel';
      images.setAttribute('aria-labelledby', 'vero-images-title');
      images.hidden = true;
      images.innerHTML = `
        <div class="feature-heading"><span class="feature-kicker">VERO / images · VERO Flare</span><h1 id="vero-images-title">Make an image from a thought.</h1><p>Describe what you want to see. Each prompt is sent to a public Hugging Face Space only after you approve it.</p></div>
        <form class="feature-form" id="vero-image-form">
          <label for="vero-image-prompt">Image prompt</label>
          <textarea id="vero-image-prompt" rows="5" maxlength="2000" placeholder="A quiet greenhouse on Mars at sunrise, editorial illustration..."></textarea>
          <div class="feature-form-meta"><span>512 × 512 · 4 steps</span><span id="vero-image-count">0 / 2,000</span></div>
          <button class="feature-submit" type="submit" id="vero-image-submit"><span aria-hidden="true">✦</span> Generate image</button>
        </form>
        <div class="feature-status" id="vero-image-status" role="status" aria-live="polite"></div>
        <div class="image-results" id="vero-image-results" aria-live="polite"></div>
        <p class="feature-footnote">Images are generated remotely and are not retained by this interface. They will not be available after you reload.</p>`;
      main.append(images);
    }
    if (!$('#vero-agents-panel')) {
      const agents = create('section', 'feature-panel feature-panel-agents');
      agents.id = 'vero-agents-panel';
      agents.setAttribute('aria-labelledby', 'vero-agents-title');
      agents.hidden = true;
      agents.innerHTML = `
        <div class="feature-heading"><span class="feature-kicker">VERO / agents</span><h1 id="vero-agents-title">Choose a mind for the task.</h1><p>Agents can search, visit and interact with remote websites when appropriate. They do not receive your previous chat history.</p></div>
        <div class="agent-picker"><label for="vero-agent-select">Agent</label><select id="vero-agent-select"><option value="ember">VERO Ember Agent</option><option value="one-axom">VERO One-Axom · Max</option></select><span class="agent-lock-note">One-Axom uses the Space’s Max mode and may use more GPU time.</span></div>
        <div class="agent-card"><div class="agent-card-mark" aria-hidden="true">E</div><div><h2 id="vero-agent-name">VERO Ember Agent</h2><p>Agents may search, visit or interact with sites; this is not guaranteed for every request.</p></div></div>
        <form class="feature-form" id="vero-agent-form"><label for="vero-agent-message">Message Ember</label><textarea id="vero-agent-message" rows="5" maxlength="4000" placeholder="What should Ember help you with?"></textarea><div class="feature-form-meta"><span>No previous history is sent</span><span id="vero-agent-count">0 / 4,000</span></div><button class="feature-submit" type="submit" id="vero-agent-submit"><span aria-hidden="true">↗</span> Send to Ember</button></form>
        <div class="feature-status" id="vero-agent-status" role="status" aria-live="polite"></div>
        <div class="agent-result" id="vero-agent-result" aria-live="polite"></div>`;
      main.append(agents);
    }
  }

  function injectFeatureModal() {
    if ($('#vero-feature-consent')) return;
    featureModal = create('div', 'feature-consent-backdrop');
    featureModal.id = 'vero-feature-consent';
    featureModal.hidden = true;
    featureModal.innerHTML = '<div class="feature-consent" role="dialog" aria-modal="true" aria-labelledby="vero-consent-title"><h2 id="vero-consent-title">Before sending</h2><div class="feature-consent-body"></div><div class="feature-consent-actions"><button type="button" class="feature-cancel">Cancel</button><button type="button" class="feature-confirm">Send</button></div></div>';
    document.body.append(featureModal);
    $('.feature-cancel', featureModal).onclick = closeFeatureModal;
    featureModal.addEventListener('click', (event) => { if (event.target === featureModal) closeFeatureModal(); });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !featureModal.hidden) closeFeatureModal();
    });
  }

  function bindNavigation() {
    document.querySelectorAll('.feature-nav-button').forEach((button) => {
      button.addEventListener('click', () => setFeature(button.dataset.feature));
    });
    $('#newChat')?.addEventListener('click', () => setFeature('chat'));
    $('#chatList')?.addEventListener('click', (event) => {
      if (event.target.closest('.chat-row') && !event.target.closest('.delete-chat')) setFeature('chat');
    });
  }

  function setFeature(feature) {
    activeFeature = feature;
    const workspace = $('#workspace');
    const composer = $('.composer-wrap');
    const images = $('#vero-images-panel');
    const agents = $('#vero-agents-panel');
    if (!workspace || !composer || !images || !agents) return;
    const inChat = feature === 'chat';
    workspace.hidden = !inChat;
    composer.hidden = !inChat;
    images.hidden = feature !== 'images';
    agents.hidden = feature !== 'agents';
    document.querySelectorAll('.feature-nav-button').forEach((button) => {
      const selected = button.dataset.feature === feature;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    document.body.classList.toggle('feature-view-open', !inChat);
    if (window.innerWidth <= 720) $('#sidebar')?.classList.remove('open');
    if (feature === 'images') $('#vero-image-prompt')?.focus({ preventScroll: true });
    if (feature === 'agents') $('#vero-agent-message')?.focus({ preventScroll: true });
  }

  function bindImageFeature() {
    const form = $('#vero-image-form');
    const prompt = $('#vero-image-prompt');
    if (!form || !prompt) return;
    prompt.addEventListener('input', () => { $('#vero-image-count').textContent = `${prompt.value.length.toLocaleString()} / 2,000`; });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = prompt.value.trim();
      if (!text || imageBusy) return;
      openFeatureModal('image', text);
    });
  }

  function bindAgentFeature() {
    const form = $('#vero-agent-form');
    const message = $('#vero-agent-message');
    const select = $('#vero-agent-select');
    if (!form || !message) return;
    message.addEventListener('input', () => { $('#vero-agent-count').textContent = `${message.value.length.toLocaleString()} / 4,000`; });
    select.addEventListener('change', () => {
      const axom = select.value === 'one-axom';
      $('#vero-agent-name').textContent = axom ? 'VERO One-Axom' : 'VERO Ember Agent';
      $('.agent-card-mark').textContent = axom ? 'A' : 'E';
      $('label[for="vero-agent-message"]').textContent = axom ? 'Message One-Axom' : 'Message Ember';
      message.placeholder = axom ? 'What should One-Axom help you with?' : 'What should Ember help you with?';
      $('#vero-agent-submit').lastChild.textContent = axom ? ' Send to One-Axom' : ' Send to Ember';
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = message.value.trim();
      if (!text || agentBusy) return;
      openFeatureModal('agent', text, select.value);
    });
  }

  function openFeatureModal(kind, text, agent = 'ember') {
    if (!featureModal) return;
    const body = $('.feature-consent-body', featureModal);
    body.textContent = '';
    const p1 = create('p', '', kind === 'image'
      ? 'Your prompt will be sent to a public Hugging Face Space to generate this image.'
      : `Your message will be sent to the remote ${agent === 'one-axom' ? 'One-Axom' : 'Ember'} agent. The provider processes the text and may search, visit or interact with remote websites; this is not guaranteed for every request.`);
    const p2 = create('p', '', 'No previous chat history is sent. Continue only if you consent to this remote processing.');
    body.append(p1, p2);
    if (kind === 'agent' && agent === 'one-axom') body.append(create('p', '', 'One-Axom uses the Space’s Max mode and may consume more ZeroGPU time.'));
    const confirm = $('.feature-confirm', featureModal);
    confirm.textContent = kind === 'image' ? 'Generate' : agent === 'one-axom' ? 'Send to One-Axom' : 'Send to Ember';
    confirm.onclick = () => { closeFeatureModal(); kind === 'image' ? generateImage(text) : sendToAgent(text, agent); };
    featureModal.hidden = false;
    confirm.focus();
  }

  function closeFeatureModal() { if (featureModal) featureModal.hidden = true; }

  async function generateImage(prompt) {
    if (imageBusy) return;
    imageBusy = true;
    const id = ++imageRequest;
    const button = $('#vero-image-submit');
    const status = $('#vero-image-status');
    button.disabled = true;
    status.textContent = 'Generating…';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), IMAGE_TIMEOUT);
    try {
      const response = await fetch(IMAGE_API, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ prompt, steps: 4, size: 512 }), signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) throw new Error(safeApiError(data, `Image service returned HTTP ${response.status}.`));
      const mime = data.mime === 'image/png' ? data.mime : '';
      const b64 = typeof data.image_b64 === 'string' && /^[A-Za-z0-9+/=\s]+$/.test(data.image_b64) ? data.image_b64.replace(/\s/g, '') : '';
      if (!mime || !b64) throw new Error('The image service returned an invalid image payload.');
      if (id !== imageRequest) return;
      const result = create('article', 'image-result');
      const image = document.createElement('img');
      image.src = `data:${mime};base64,${b64}`;
      image.alt = prompt;
      const caption = create('p', '', prompt);
      const download = create('a', 'feature-download', 'Download image');
      download.href = image.src;
      download.download = `vero-image-${Date.now()}.png`;
      result.append(image, caption, download);
      $('#vero-image-results').prepend(result);
      status.textContent = 'Image ready. It is only available in this session.';
    } catch (error) {
      if (id !== imageRequest) return;
      status.textContent = error.name === 'AbortError' ? 'The image request timed out. Please try again.' : `Could not generate the image: ${error.message}`;
    } finally {
      clearTimeout(timeout);
      if (id === imageRequest) { imageBusy = false; button.disabled = false; }
    }
  }

  async function sendToAgent(message, agent) {
    if (agentBusy) return;
    agentBusy = true;
    const id = ++agentRequest;
    const button = $('#vero-agent-submit');
    const select = $('#vero-agent-select');
    const status = $('#vero-agent-status');
    const result = $('#vero-agent-result');
    const name = agent === 'one-axom' ? 'One-Axom' : 'Ember';
    const mode = agent === 'one-axom' ? '🔒 MAX' : '🔥 Normal';
    const session = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    button.disabled = true;
    select.disabled = true;
    status.textContent = `Connecting to ${name}…`;
    result.textContent = '';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AGENT_TIMEOUT);
    try {
      const call = async (endpoint, data) => {
        const start = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ data, session_hash: session }), signal: controller.signal });
        const startData = await start.json().catch(() => ({}));
        if (!start.ok || typeof startData.event_id !== 'string') throw new Error(safeApiError(startData, `${name} returned HTTP ${start.status}.`));
        const stream = await fetch(`${endpoint}/${encodeURIComponent(startData.event_id)}`, { headers: { Accept: 'text/event-stream' }, signal: controller.signal });
        if (!stream.ok || !stream.body) throw new Error(`${name} stream returned HTTP ${stream.status}.`);
        return readAgentStream(stream.body, result, status, id, name);
      };
      const first = await call(AGENT_API, [message, [], mode, '🇬🇧 English', null]);
      if (first.consentRequired && agent === 'one-axom') {
        status.textContent = 'Starting One-Axom with your approval…';
        const second = await call(AGENT_API.replace(/chat_fn$/, 'consent_run'), [[], mode, '🇬🇧 English']);
        if (!second.hasAnswer) throw new Error('One-Axom returned no answer.');
      } else if (!first.hasAnswer) throw new Error('The agent returned no answer.');
      if (id === agentRequest) status.textContent = `${name} finished.`;
    } catch (error) {
      if (id === agentRequest) status.textContent = error.name === 'AbortError' ? `The ${name} request timed out. Please try again.` : `Could not reach ${name}: ${error.message}`;
    } finally {
      clearTimeout(timeout);
      if (id === agentRequest) { agentBusy = false; button.disabled = false; select.disabled = false; }
    }
  }

  async function readAgentStream(body, output, status, requestId, name) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastAssistant = '';
    let completed = false;
    let consentRequired = false;
    const consume = (chunk) => {
      buffer += chunk;
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      blocks.forEach((block) => {
        const eventLine = block.split(/\r?\n/).find((line) => line.startsWith('event:'));
        const event = eventLine ? eventLine.slice(6).trim() : '';
        const dataLines = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
        if (!dataLines.length) return;
        const raw = dataLines.join('\n');
        if (raw === '[DONE]') return;
        let payload;
        try { payload = JSON.parse(raw); } catch (_) { return; }
        if (event === 'error') throw new Error('The agent service reported an error. Please try again.');
        if (event === 'complete') completed = true;
        if (Array.isArray(payload) && typeof payload[2] === 'string' && /waiting for your consent/i.test(payload[2])) consentRequired = true;
        const text = extractAgentText(payload);
        if (text) {
          lastAssistant = text;
          renderAgentText(output, text);
          status.textContent = `${name} is thinking…`;
        }
      });
    };
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
      if (requestId !== agentRequest) return;
    }
    consume(decoder.decode() + '\n\n');
    if (!completed) throw new Error('The agent did not complete its response. Please try again.');
    return { hasAnswer: Boolean(lastAssistant), consentRequired };
  }

  function extractAgentText(payload) {
    let first = payload;
    if (Array.isArray(payload)) first = payload[0];
    if (!Array.isArray(first)) return '';
    let last = '';
    first.forEach((message) => {
      if (!message || message.role !== 'assistant' || !Array.isArray(message.content)) return;
      const text = message.content.filter((part) => part && part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('');
      if (text) last = text;
    });
    return last;
  }

  function renderAgentText(output, text) {
    output.textContent = '';
    const fragment = document.createDocumentFragment();
    const urlPattern = /https?:\/\/[^\s<]+/g;
    let cursor = 0;
    text.replace(urlPattern, (url, offset) => {
      if (offset > cursor) fragment.append(document.createTextNode(text.slice(cursor, offset)));
      const clean = url.replace(/[),.;!?]+$/, '');
      const link = create('a', '', clean);
      link.href = clean;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      fragment.append(link);
      cursor = offset + clean.length;
      return url;
    });
    if (cursor < text.length) fragment.append(document.createTextNode(text.slice(cursor)));
    output.append(fragment);
  }

  function safeApiError(data, fallback) {
    const candidate = data && (data.error || data.message || data.detail);
    if (typeof candidate !== 'string') return fallback;
    if (/zero\s*gpu/i.test(candidate)) return 'The public Space has reached a ZeroGPU limit or is temporarily unavailable. Please try again later.';
    const cleaned = candidate.replace(/(?:bearer|token|api[_ -]?key)\s*[:=]?\s*[^\s,;]+/gi, '[redacted]').slice(0, 300);
    return cleaned || fallback;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
