/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { NextRequest, NextResponse } from 'next/server';

/*! NuCRM chat widget — Property of abetworks.in. (c) 2026 abetworks.in. All Rights Reserved. Proprietary & confidential. */

/**
 * Embeddable live-chat widget (#4763).
 *
 * Usage:
 *   <script src="https://<crm>/api/embed/chat.js" data-tenant="<workspace uuid>" async></script>
 *
 * The server half already existed (GET config / POST session at
 * /api/tenant/chat/widget, agent replies at /api/tenant/chat/:id/messages);
 * this is the missing browser asset. The visitor's two credentials are the
 * session id and the visitor id, both kept in localStorage.
 */
const WIDGET_JS = `/*! NuCRM chat widget | Property of abetworks.in | (c) 2026 abetworks.in | All Rights Reserved */
(function () {
  'use strict';

  var script = document.currentScript;
  var BASE = script ? script.src.replace(/\\/api\\/embed\\/chat\\.js.*$/, '') : '';
  var query = script && script.src.indexOf('?') !== -1 ? script.src.split('?')[1] : '';
  var params = typeof URLSearchParams !== 'undefined' ? new URLSearchParams(query) : null;
  var TENANT = (script && script.getAttribute('data-tenant')) || (params ? params.get('tenant') : null);

  if (!TENANT) {
    console.error('[NuCRM] chat.js requires data-tenant="<workspace id>"');
    return;
  }

  var VISITOR_KEY = 'nucrm_chat_visitor';
  var SESSION_KEY = 'nucrm_chat_session:' + TENANT;
  var config = null;
  var sessionId = null;
  var opened = false;
  var polling = null;
  var bubble = null;
  var panel = null;
  var messagesEl = null;
  var inputEl = null;
  var statusEl = null;

  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }
  function visitorId() {
    var existing = read(VISITOR_KEY);
    if (existing) return existing;
    var id = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'v-' + Date.now() + '-' + Math.random().toString(16).slice(2);
    write(VISITOR_KEY, id);
    return id;
  }
  function deadline(ms) {
    return (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;
  }
  function request(path, options) {
    options = options || {};
    options.signal = deadline(15000);
    return fetch(BASE + path, options).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) {
          var error = body && body.error;
          var message = typeof error === 'string' ? error
            : (error && error.message) || ('Request failed (' + res.status + ')');
          throw new Error(message);
        }
        return body;
      });
    });
  }

  function buildPanel() {
    panel = document.createElement('div');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Live chat');
    panel.style.cssText = 'position:fixed;bottom:88px;right:20px;z-index:2147483000;width:340px;max-width:calc(100vw - 24px);height:460px;max-height:calc(100vh - 120px);display:none;flex-direction:column;background:#fff;color:#111;border-radius:14px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.3);font-family:system-ui,-apple-system,sans-serif';

    var header = document.createElement('div');
    header.style.cssText = 'padding:12px 14px;font-weight:600;font-size:14px;color:' + config.textColor + ';background:' + config.primaryColor;
    header.textContent = config.greeting;

    messagesEl = document.createElement('div');
    messagesEl.style.cssText = 'flex:1;overflow-y:auto;padding:12px;background:#f8fafc;display:flex;flex-direction:column;gap:8px';

    statusEl = document.createElement('div');
    statusEl.setAttribute('role', 'status');
    statusEl.style.cssText = 'padding:0 12px 6px;font-size:12px;color:#b91c1c';

    var form = document.createElement('form');
    form.style.cssText = 'display:flex;gap:8px;padding:10px;border-top:1px solid #e2e8f0;background:#fff';

    inputEl = document.createElement('input');
    inputEl.type = 'text';
    inputEl.placeholder = 'Type a message…';
    inputEl.setAttribute('aria-label', 'Message');
    inputEl.style.cssText = 'flex:1;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:13px;outline:none';

    var send = document.createElement('button');
    send.type = 'submit';
    send.textContent = 'Send';
    send.style.cssText = 'border:0;border-radius:8px;padding:8px 12px;font-size:13px;font-weight:600;cursor:pointer;color:' + config.textColor + ';background:' + config.primaryColor;

    form.appendChild(inputEl);
    form.appendChild(send);
    form.onsubmit = function (event) { event.preventDefault(); sendMessage(); };

    panel.appendChild(header);
    panel.appendChild(messagesEl);
    panel.appendChild(statusEl);
    panel.appendChild(form);
    document.body.appendChild(panel);
  }

  function buildBubble() {
    bubble = document.createElement('button');
    bubble.type = 'button';
    bubble.setAttribute('aria-label', 'Open live chat');
    bubble.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:2147483000;width:56px;height:56px;border-radius:9999px;border:0;cursor:pointer;font-size:24px;line-height:1;color:' + config.textColor + ';background:' + config.bubbleColor + ';box-shadow:0 8px 30px rgba(0,0,0,.25)';
    bubble.textContent = '💬';
    bubble.onclick = toggle;
    document.body.appendChild(bubble);
  }

  function ensureSession() {
    if (!sessionId) sessionId = read(SESSION_KEY);
    if (sessionId) return Promise.resolve(sessionId);
    return request('/api/tenant/chat/widget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visitorId: visitorId(), tenantId: TENANT })
    }).then(function (body) {
      sessionId = body.data.id;
      write(SESSION_KEY, sessionId);
      return sessionId;
    });
  }

  function addBubble(message) {
    var el = document.createElement('div');
    var mine = message.sender_type === 'visitor';
    el.style.cssText = 'max-width:80%;padding:8px 10px;border-radius:10px;font-size:13px;line-height:1.35;white-space:pre-wrap;word-break:break-word;' + (mine
      ? 'align-self:flex-end;color:' + config.textColor + ';background:' + config.primaryColor
      : 'align-self:flex-start;background:#fff;border:1px solid #e2e8f0');
    // textContent, not innerHTML: agent and visitor text are untrusted.
    el.textContent = message.content;
    messagesEl.appendChild(el);
  }

  function loadMessages() {
    if (!sessionId) return;
    request('/api/tenant/chat/widget/' + encodeURIComponent(sessionId) + '/messages?visitorId=' + encodeURIComponent(visitorId()))
      .then(function (body) {
        var list = body.data || [];
        messagesEl.innerHTML = '';
        list.forEach(addBubble);
        messagesEl.scrollTop = messagesEl.scrollHeight;
        statusEl.textContent = '';
      })
      .catch(function (error) { statusEl.textContent = error.message; });
  }

  function sendMessage() {
    var content = inputEl.value.trim();
    if (!content) return;
    inputEl.value = '';
    statusEl.textContent = '';
    ensureSession().then(function (id) {
      return request('/api/tenant/chat/widget/' + encodeURIComponent(id) + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visitorId: visitorId(), content: content })
      });
    }).then(loadMessages).catch(function (error) { statusEl.textContent = error.message; });
  }

  function toggle() {
    opened = !opened;
    panel.style.display = opened ? 'flex' : 'none';
    if (opened) {
      ensureSession().then(function () {
        loadMessages();
        if (polling) clearInterval(polling);
        polling = setInterval(loadMessages, 5000);
      }).catch(function (error) { statusEl.textContent = error.message; });
    } else if (polling) {
      clearInterval(polling);
      polling = null;
    }
  }

  function init() {
    request('/api/tenant/chat/widget?tenantId=' + encodeURIComponent(TENANT))
      .then(function (body) {
        config = body.data;
        buildPanel();
        buildBubble();
      })
      .catch(function (error) {
        console.error('[NuCRM] chat widget failed to load:', error);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
`;

export async function GET(_req: NextRequest) {
  return new NextResponse(WIDGET_JS, {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300, s-maxage=600',
    },
  });
}

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
    },
  });
}
