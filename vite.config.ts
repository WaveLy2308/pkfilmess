import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {pkCourseBannerPlugin} from './viteCourseBannerPlugin';
import {pkCatalogBridgePlugin} from './viteCatalogBridgePlugin';
import {pkPlayerMp4FixPlugin} from './vitePlayerMp4FixPlugin';
import {pkPlayerNetflixAdPlugin} from './vitePlayerNetflixAdPlugin';
import {pkPkPartyEnhancementsPlugin} from './vitePkPartyEnhancementsPlugin';

function pkCatalogClientPlugin() {
  const TARGET_PAGES = new Set([
    'index.html',
    'catalogo.html',
    'pesquisar.html',
    'detalhes.html',
    'infantil.html',
    'player.html',
    'perfil.html',
    'pkparty.html',
    'login.html',
    'tv.html',
    'admin.html',
    'vip.html',
    'amigos.html',
    'sitegrazy.html'
  ]);
  const NOTIF_PAGES = new Set([
    'index.html',
    'catalogo.html',
    'pesquisar.html',
    'detalhes.html',
    'infantil.html',
    'perfil.html',
    'pkparty.html',
    'vip.html',
    'amigos.html'
  ]);
  return {
    name: 'pk-catalog-client-inject',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (!TARGET_PAGES.has(pageName)) {
          return html;
        }
        let scriptsToInject = '';
        if (!html.includes('src="/pkCatalogClient.js"')) {
          scriptsToInject += `    <script src="/pkCatalogClient.js"></script>\n`;
        }
        if (NOTIF_PAGES.has(pageName) && !html.includes('src="/pkNotificationsClient.js"')) {
          scriptsToInject += `    <script src="/pkNotificationsClient.js" defer></script>\n`;
        }
        if (scriptsToInject && html.includes('</head>')) {
          return html.replace('</head>', `${scriptsToInject}</head>`);
        }
        return html;
      },
    },
  };
}

// Automatically include all .html files in root directory (excluding dynamic/blocked server routes)
const getHtmlInputs = () => {
  const inputs: Record<string, string> = {};
  const files = fs.readdirSync(__dirname);
  files.forEach((file) => {
    if (file.endsWith('.html') && file !== 'rave.html' && file !== 'canais.html') {
      const name = file.replace(/\.html$/, '');
      inputs[name] = path.resolve(__dirname, file);
    }
  });
  return inputs;
};

// Replaces blocking splash/spinner auth overlay with a zero-FOUC, single continuous shimmer skeleton
function pkShimmerGatePlugin() {
  const shimmerCss = `        html.pk-auth-locked,
        html.pk-auth-locked body,
        html.pk-content-loading,
        html.pk-content-loading body {
            overflow: hidden !important;
            background: #000000 !important;
            min-height: 100vh !important;
        }
        html.pk-auth-locked body > *:not(#pkAuthGateOverlay) {
            display: none !important;
            visibility: hidden !important;
            pointer-events: none !important;
        }
        #pkAuthGateOverlay {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            background: #050507;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            pointer-events: none;
        }
        .pk-sk {
            background: linear-gradient(90deg, #111115 20%, #1e1e26 50%, #111115 80%);
            background-size: 220% 100%;
            animation: pkGateShimmer 1.3s ease-in-out infinite;
            border-radius: 10px;
            flex-shrink: 0;
        }
        @keyframes pkGateShimmer {
            0% { background-position: 200% 0; }
            100% { background-position: -200% 0; }
        }
        @media (prefers-reduced-motion: reduce) {
            .pk-sk { animation: none; }
        }
        .pk-sk-nav {
            height: 66px;
            padding: 0 3.5%;
            display: flex;
            align-items: center;
            justify-content: space-between;
            border-bottom: 1px solid rgba(255, 255, 255, 0.06);
            flex-shrink: 0;
        }
        .pk-sk-nav-l { display: flex; align-items: center; gap: 20px; }
        .pk-sk-brand { width: 108px; height: 30px; border-radius: 6px; }
        .pk-sk-link { width: 64px; height: 13px; border-radius: 999px; display: none; }
        .pk-sk-nav-r { display: flex; align-items: center; gap: 14px; }
        .pk-sk-circle { width: 32px; height: 32px; border-radius: 8px; }
        .pk-sk-wrap {
            width: 100%;
            max-width: 1800px;
            margin: 0 auto;
            padding: 20px 3.5% 40px;
            display: flex;
            flex-direction: column;
            gap: 24px;
            flex: 1;
        }
        .pk-sk-hero {
            width: 100%;
            height: clamp(230px, 44vh, 470px);
            border-radius: 16px;
            padding: clamp(18px, 3vw, 40px);
            display: flex;
            flex-direction: column;
            justify-content: flex-end;
            gap: 12px;
            background: #0d0d11;
            border: 1px solid rgba(255, 255, 255, 0.04);
        }
        .pk-sk-row-title { width: clamp(140px, 22vw, 240px); height: 20px; }
        .pk-sk-row {
            display: flex;
            gap: clamp(10px, 1.2vw, 16px);
            overflow: hidden;
        }
        .pk-sk-poster {
            width: clamp(118px, 13.5vw, 195px);
            aspect-ratio: 2 / 3;
            border-radius: 10px;
        }
        .pk-sk-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(clamp(120px, 14.5vw, 190px), 1fr));
            gap: clamp(10px, 1.4vw, 18px);
        }
        .pk-sk-grid .pk-sk-poster { width: 100%; }
        .pk-sk-wide-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(clamp(160px, 22vw, 280px), 1fr));
            gap: clamp(12px, 1.6vw, 20px);
        }
        .pk-sk-wide-card { width: 100%; aspect-ratio: 16 / 10; border-radius: 12px; }
        .pk-sk-chips { display: flex; gap: 10px; flex-wrap: wrap; }
        .pk-sk-chip { width: 92px; height: 34px; border-radius: 999px; }
        .pk-sk-details-head {
            display: flex;
            flex-wrap: wrap;
            gap: 24px;
            align-items: flex-end;
            padding-top: clamp(24px, 6vh, 64px);
        }
        .pk-sk-details-poster {
            width: clamp(140px, 18vw, 230px);
            aspect-ratio: 2 / 3;
            border-radius: 12px;
        }
        .pk-sk-details-meta {
            flex: 1;
            min-width: 220px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }
        .pk-sk-player-stage {
            width: 100%;
            height: clamp(240px, 62vh, 680px);
            border-radius: 14px;
        }
        .pk-sk-sidebar-layout {
            display: flex;
            flex: 1;
            min-height: 0;
        }
        .pk-sk-sidebar {
            display: none;
            width: 230px;
            padding: 20px 16px;
            border-right: 1px solid rgba(255, 255, 255, 0.06);
            flex-direction: column;
            gap: 14px;
            flex-shrink: 0;
        }
        @media (min-width: 768px) {
            .pk-sk-link { display: block; }
            .pk-sk-sidebar { display: flex; }
        }
        html:not(.pk-auth-locked):not(.pk-content-loading) #pkAuthGateOverlay {
            display: none !important;
        }`;

  const gateHeadScript = `        (function () {
            var root = document.documentElement;
            root.classList.add('pk-auth-locked');
            function getSafeNext() {
                try {
                    var cleanPath = (window.location.pathname || '').replace(/^\\/+/, '');
                    var qs = window.location.search || '';
                    var hash = window.location.hash || '';
                    if (cleanPath.toLowerCase().indexOf('profile/') === 0) {
                        return encodeURIComponent('/' + cleanPath + qs + hash);
                    }
                    var seg = cleanPath.split('/')[0] || 'index.html';
                    var full = seg + qs + hash;
                    return full === 'index.html' ? '' : encodeURIComponent(full);
                } catch (_) {
                    return '';
                }
            }
            function kickOut(target) {
                try {
                    localStorage.removeItem('pkfilmes_supabase_auth');
                    localStorage.removeItem('currentUserProfile');
                    localStorage.removeItem('pk_device_onboarded');
                    localStorage.removeItem('pk_profile_gate_seen_uid');
                    sessionStorage.removeItem('pk_profile_gate_done');
                    sessionStorage.removeItem('pk_profile_gate_uid');
                    sessionStorage.removeItem('pk_verified_uid');
                    sessionStorage.removeItem('pk_verified_token');
                    sessionStorage.removeItem('pk_verified_at');
                    var _iptvKeys = [];
                    for (var _ik = 0; _ik < localStorage.length; _ik++) {
                        var _kName = localStorage.key(_ik);
                        if (_kName && (_kName.indexOf('pk_user_iptv_config_') === 0 || _kName.indexOf('pk_admin_iptv_config_') === 0)) {
                            _iptvKeys.push(_kName);
                        }
                    }
                    _iptvKeys.forEach(function (k) { localStorage.removeItem(k); });
                } catch (_) {}
                var next = getSafeNext();
                window.location.replace(target || (next ? ('/login.html?next=' + next) : '/login.html'));
            }
            try {
                var params = new URLSearchParams(window.location.search);
                if (params.has('from')) {
                    params.delete('from');
                    if (window.history && window.history.replaceState) {
                        var cleanQs = params.toString();
                        window.history.replaceState({}, '', window.location.pathname + (cleanQs ? '?' + cleanQs : '') + window.location.hash);
                    }
                }
                var isAuthCallback = /(?:#|&)(?:access_token|refresh_token|type=recovery|error_description)=/i.test(window.location.hash || '') ||
                    params.has('code') ||
                    params.get('type') === 'recovery';
                if (isAuthCallback) {
                    root.classList.remove('pk-auth-locked');
                    return;
                }
                var rawAuth = localStorage.getItem('pkfilmes_supabase_auth');
                if (!rawAuth) { kickOut(); return; }
                var parsed = JSON.parse(rawAuth);
                var sessionObj = (parsed && parsed.currentSession) ? parsed.currentSession : parsed;
                var accessToken = sessionObj && typeof sessionObj.access_token === 'string' ? sessionObj.access_token.trim() : '';
                var refreshToken = sessionObj && typeof sessionObj.refresh_token === 'string' ? sessionObj.refresh_token.trim() : '';
                var userObj = (sessionObj && sessionObj.user) || (parsed && parsed.user) || null;
                var jwtRegex = /^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/;
                if (!accessToken || !jwtRegex.test(accessToken) || !userObj || !userObj.id) {
                    kickOut();
                    return;
                }
                try {
                    var payloadB64 = accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
                    var payload = JSON.parse(atob(payloadB64));
                    if (!payload || !payload.sub || (payload.exp && payload.exp * 1000 < Date.now() && !refreshToken)) {
                        kickOut();
                        return;
                    }
                } catch (_) {
                    kickOut();
                    return;
                }
                var isUnlockedByModule = false;
                var overlaySeen = false;
                var gateObserver = new MutationObserver(function () {
                    if (isUnlockedByModule) return;
                    if (!root.classList.contains('pk-auth-locked')) {
                        root.classList.add('pk-auth-locked');
                    }
                    var cssEl = document.getElementById('pkAuthGateCss');
                    var overlayEl = document.getElementById('pkAuthGateOverlay');
                    if (overlayEl) overlaySeen = true;
                    if (!cssEl || ((overlaySeen || document.readyState !== 'loading') && document.body && !overlayEl)) {
                        try { if (document.body) document.body.innerHTML = ''; } catch (_) {}
                        var next = getSafeNext();
                        window.location.replace(next ? ('/login.html?next=' + next) : '/login.html');
                    }
                });
                gateObserver.observe(root, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });

                function isPageContentReady() {
                    try {
                        var cleanPath = (window.location.pathname || '').replace(/^\\/+/, '');
                        var seg = cleanPath.split('/')[0].toLowerCase();
                        var page = cleanPath.toLowerCase().indexOf('profile/') === 0
                            ? 'perfil.html'
                            : ((!seg || seg === 'index' || seg === 'index.html') ? 'index.html' : (seg.indexOf('.html') !== -1 ? seg : seg + '.html'));
                        if (page === 'vip.html') {
                            return true;
                        }
                        if (page === 'perfil.html') {
                            var hdn = document.getElementById('heroDisplayName');
                            var pnf = document.getElementById('profileNotFoundBox');
                            return !!((hdn && hdn.textContent && hdn.textContent.trim() !== 'Carregando...') || (pnf && !pnf.classList.contains('hidden')));
                        }
                        if (page === 'index.html' || page === 'infantil.html') {
                            var sec = document.getElementById('movieSections');
                            var pop = document.getElementById('popularSliderRow');
                            return !!(sec && !sec.querySelector('.skeleton') && sec.children.length > 0 && (!pop || !pop.querySelector('.skeleton')));
                        }
                        if (page === 'catalogo.html') {
                            var grid = document.getElementById('resultsGrid');
                            return !!(grid && !grid.querySelector('.skeleton') && grid.children.length > 0);
                        }
                        if (page === 'pesquisar.html') {
                            var tr = document.getElementById('trendingRow');
                            var rg = document.getElementById('resultsGrid');
                            return !!(tr && !tr.querySelector('.skeleton') && tr.children.length > 0 && (!rg || !rg.querySelector('.skeleton')));
                        }
                        if (page === 'canais.html') {
                            var cg = document.querySelector('.grid-canais');
                            return !!(cg && !cg.querySelector('.animate-pulse') && cg.children.length > 0);
                        }
                        if (page === 'detalhes.html') {
                            var syn = document.getElementById('movieSynopsis');
                            return !!(syn && syn.textContent && syn.textContent.trim() !== 'Carregando informações...');
                        }
                        if (page === 'amigos.html') {
                            var ug = document.getElementById('usersGrid');
                            var rc = document.getElementById('resultsCount');
                            return !!(ug && (ug.children.length > 0 || (rc && rc.textContent && rc.textContent.trim() !== 'Carregando...')));
                        }
                        if (page === 'pkparty.html') {
                            var als = document.getElementById('authLoadingSection');
                            var ms = document.getElementById('mainSection');
                            var as = document.getElementById('authSection');
                            return !!((als && als.classList.contains('hidden')) || (ms && !ms.classList.contains('hidden')) || (as && !as.classList.contains('hidden')));
                        }
                        return true;
                    } catch (_) {
                        return true;
                    }
                }

                var shimmerRevealed = false;
                function finishShimmerReveal() {
                    if (shimmerRevealed) return;
                    shimmerRevealed = true;
                    root.classList.remove('pk-content-loading');
                    root.classList.remove('pk-auth-locked');
                    var overlayEl = document.getElementById('pkAuthGateOverlay');
                    if (overlayEl) {
                        overlayEl.style.transition = 'opacity 0.16s ease';
                        overlayEl.style.opacity = '0';
                        setTimeout(function () {
                            if (overlayEl.parentNode) overlayEl.parentNode.removeChild(overlayEl);
                        }, 170);
                    }
                }

                window.__pkClaimGateControl = function () {
                    delete window.__pkClaimGateControl;
                    return {
                        unlock: function () {
                            isUnlockedByModule = true;
                            gateObserver.disconnect();
                            root.classList.add('pk-content-loading');
                            root.classList.remove('pk-auth-locked');
                            if (isPageContentReady()) {
                                finishShimmerReveal();
                                return;
                            }
                            var startedAt = Date.now();
                            var pollId = setInterval(function () {
                                if (shimmerRevealed) {
                                    clearInterval(pollId);
                                    return;
                                }
                                if (isPageContentReady() || Date.now() - startedAt > 2000) {
                                    clearInterval(pollId);
                                    finishShimmerReveal();
                                }
                            }, 60);
                            setTimeout(function () {
                                clearInterval(pollId);
                                finishShimmerReveal();
                            }, 2400);
                        },
                        lockAndRedirect: function (target) {
                            isUnlockedByModule = false;
                            root.classList.remove('pk-content-loading');
                            root.classList.add('pk-auth-locked');
                            try { if (document.body) document.body.innerHTML = ''; } catch (_) {}
                            var nextUrl = target || '/login.html';
                            if (nextUrl.indexOf('login.html') === 0) nextUrl = '/' + nextUrl;
                            window.location.replace(nextUrl);
                        }
                    };
                };
            } catch (_) {
                kickOut();
            }
        })();`;

  const topNavHtml = `        <div class="pk-sk-nav">
            <div class="pk-sk-nav-l">
                <div class="pk-sk pk-sk-brand"></div>
                <div class="pk-sk pk-sk-link"></div>
                <div class="pk-sk pk-sk-link"></div>
                <div class="pk-sk pk-sk-link"></div>
            </div>
            <div class="pk-sk-nav-r">
                <div class="pk-sk pk-sk-circle"></div>
                <div class="pk-sk pk-sk-circle"></div>
            </div>
        </div>`;

  const posterCards6 = `                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>
                <div class="pk-sk pk-sk-poster"></div>`;

  function buildShimmerBody(pageName: string): string {
    if (pageName === 'catalogo.html' || pageName === 'pesquisar.html') {
      return `${topNavHtml}
        <div class="pk-sk-wrap">
            <div class="pk-sk" style="width:clamp(180px,35vw,320px);height:32px;"></div>
            <div class="pk-sk" style="width:100%;max-width:620px;height:44px;border-radius:10px;"></div>
            <div class="pk-sk-chips">
                <div class="pk-sk pk-sk-chip"></div>
                <div class="pk-sk pk-sk-chip"></div>
                <div class="pk-sk pk-sk-chip"></div>
                <div class="pk-sk pk-sk-chip"></div>
            </div>
            <div class="pk-sk-grid">
${posterCards6}
${posterCards6}
            </div>
        </div>`;
    }

    if (pageName === 'detalhes.html') {
      return `${topNavHtml}
        <div class="pk-sk-wrap">
            <div class="pk-sk-details-head">
                <div class="pk-sk pk-sk-details-poster"></div>
                <div class="pk-sk pk-sk-details-meta">
                    <div class="pk-sk" style="width:clamp(180px,45%,420px);height:34px;"></div>
                    <div class="pk-sk" style="width:clamp(140px,28%,260px);height:16px;"></div>
                    <div class="pk-sk" style="width:100%;max-width:560px;height:14px;"></div>
                    <div class="pk-sk" style="width:82%;max-width:480px;height:14px;"></div>
                    <div class="pk-sk-chips" style="padding-top:6px;">
                        <div class="pk-sk" style="width:136px;height:42px;border-radius:8px;"></div>
                        <div class="pk-sk" style="width:136px;height:42px;border-radius:8px;"></div>
                    </div>
                </div>
            </div>
            <div class="pk-sk pk-sk-row-title" style="margin-top:12px;"></div>
            <div class="pk-sk-row">
${posterCards6}
            </div>
        </div>`;
    }

    if (pageName === 'player.html') {
      return `        <div class="pk-sk-wrap" style="padding:0;max-width:none;height:100vh;height:100dvh;gap:0;">
            <div class="pk-sk pk-sk-player-stage" style="height:100%;border-radius:0;"></div>
        </div>`;
    }

    if (pageName === 'canais.html' || pageName === 'amigos.html' || pageName === 'vip.html') {
      return `        <div class="pk-sk-sidebar-layout">
            <div class="pk-sk-sidebar">
                <div class="pk-sk pk-sk-brand" style="margin-bottom:14px;"></div>
                <div class="pk-sk" style="width:100%;height:38px;"></div>
                <div class="pk-sk" style="width:100%;height:38px;"></div>
                <div class="pk-sk" style="width:100%;height:38px;"></div>
                <div class="pk-sk" style="width:100%;height:38px;"></div>
                <div class="pk-sk" style="width:100%;height:38px;"></div>
            </div>
            <div class="pk-sk-wrap">
                <div class="pk-sk" style="width:clamp(180px,30vw,300px);height:30px;"></div>
                <div class="pk-sk" style="width:100%;height:clamp(150px,24vh,240px);border-radius:14px;"></div>
                <div class="pk-sk-wide-grid">
                    <div class="pk-sk pk-sk-wide-card"></div>
                    <div class="pk-sk pk-sk-wide-card"></div>
                    <div class="pk-sk pk-sk-wide-card"></div>
                    <div class="pk-sk pk-sk-wide-card"></div>
                    <div class="pk-sk pk-sk-wide-card"></div>
                    <div class="pk-sk pk-sk-wide-card"></div>
                </div>
            </div>
        </div>`;
    }

    if (pageName === 'pkparty.html' || pageName === 'perfil.html') {
      return `${topNavHtml}
        <div class="pk-sk-wrap">
            <div class="pk-sk" style="width:100%;height:clamp(170px,28vh,260px);border-radius:16px;"></div>
            <div class="pk-sk-wide-grid">
                <div class="pk-sk pk-sk-wide-card"></div>
                <div class="pk-sk pk-sk-wide-card"></div>
                <div class="pk-sk pk-sk-wide-card"></div>
                <div class="pk-sk pk-sk-wide-card"></div>
                <div class="pk-sk pk-sk-wide-card"></div>
                <div class="pk-sk pk-sk-wide-card"></div>
            </div>
        </div>`;
    }

    // Default (index.html, infantil.html): Netflix home hero + horizontal rows
    return `${topNavHtml}
        <div class="pk-sk-wrap">
            <div class="pk-sk-hero">
                <div class="pk-sk" style="width:clamp(170px,38%,420px);height:clamp(26px,4vh,42px);"></div>
                <div class="pk-sk" style="width:clamp(210px,50%,520px);height:14px;"></div>
                <div class="pk-sk-chips" style="padding-top:4px;">
                    <div class="pk-sk" style="width:128px;height:40px;border-radius:8px;"></div>
                    <div class="pk-sk" style="width:128px;height:40px;border-radius:8px;"></div>
                </div>
            </div>
            <div class="pk-sk pk-sk-row-title"></div>
            <div class="pk-sk-row">
${posterCards6}
            </div>
            <div class="pk-sk pk-sk-row-title"></div>
            <div class="pk-sk-row">
${posterCards6}
            </div>
        </div>`;
  }

  return {
    name: 'pk-shimmer-gate',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        if (!html.includes('id="pkAuthGateOverlay"')) return html;
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        const shimmerBody = buildShimmerBody(pageName);
        return html
          .replace(
            /<style id="pkAuthGateCss">[\s\S]*?<\/style>\s*<script>[\s\S]*?window\.__pkClaimGateControl[\s\S]*?<\/script>/,
            `<style id="pkAuthGateCss">\n${shimmerCss}\n    </style>\n    <script>\n${gateHeadScript}\n    </script>`
          )
          .replace(
            /<div id="pkAuthGateOverlay"[^>]*>\s*<div class="pk-gate-brand">PK FILMES<\/div>\s*<div class="pk-gate-spinner"><\/div>\s*<\/div>/,
            `<div id="pkAuthGateOverlay" aria-hidden="true">\n${shimmerBody}\n    </div>`
          );
      },
    },
  };
}

function pkFindFriendsPlugin() {
  const friendsCss = `
        /* ==================== ENCONTRE AMIGOS PARA ASSISTIR COM VOCÊ ==================== */
        .pk-friends-section {
            padding: 12px 3.5% 18px;
            width: 100%;
            position: relative;
        }
        .pk-friends-header {
            display: flex;
            flex-wrap: wrap;
            align-items: flex-end;
            justify-content: space-between;
            gap: 12px 20px;
            margin-bottom: 12px;
        }
        .pk-friends-heading-group {
            display: flex;
            flex-direction: column;
            gap: 3px;
            min-width: 0;
        }
        .pk-friends-title {
            font-size: 20px;
            font-weight: 700;
            color: #ffffff;
            letter-spacing: -0.3px;
            text-wrap: balance;
        }
        .pk-friends-subtitle {
            font-size: 13px;
            color: #a1a1aa;
            font-weight: 500;
            font-variant-numeric: tabular-nums;
        }
        .pk-friends-controls {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
        }
        .pk-friends-tabs {
            display: inline-flex;
            align-items: center;
            gap: 2px;
            padding: 3px;
            border-radius: 8px;
            background: #111115;
            border: 1px solid rgba(255, 255, 255, 0.08);
        }
        .pk-friends-tab {
            background: transparent;
            border: none;
            color: #a1a1aa;
            font-size: 12px;
            font-weight: 600;
            padding: 6px 12px;
            min-height: 32px;
            border-radius: 6px;
            cursor: pointer;
            white-space: nowrap;
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            font-variant-numeric: tabular-nums;
            transition: background 0.16s ease, color 0.16s ease;
        }
        .pk-tab-crown { color: #f5b50a; font-size: 11px; }
        .pk-friends-tab:hover { color: #ffffff; }
        .pk-friends-tab.active {
            background: #ffffff;
            color: #09090b;
            font-weight: 700;
        }
        .pk-friends-tab[data-ff-filter="vip"].active {
            background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%);
            color: #09090b;
        }
        .pk-friends-tab[data-ff-filter="vip"].active .pk-tab-crown {
            color: #09090b;
        }
        .pk-friends-create-btn {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            padding: 0 14px;
            min-height: 38px;
            border-radius: 8px;
            background: #e50914;
            color: #ffffff;
            font-size: 12.5px;
            font-weight: 700;
            border: none;
            cursor: pointer;
            white-space: nowrap;
            flex-shrink: 0;
            transition: background 0.16s ease, transform 0.16s ease;
        }
        .pk-friends-create-btn:hover {
            background: #f6121d;
            transform: translateY(-1px);
        }
        .pk-friends-seeall {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 0 13px;
            min-height: 38px;
            border-radius: 8px;
            background: rgba(255, 255, 255, 0.06);
            border: 1px solid rgba(255, 255, 255, 0.12);
            color: #e4e4e7;
            font-size: 12.5px;
            font-weight: 600;
            text-decoration: none;
            white-space: nowrap;
            flex-shrink: 0;
            transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease;
        }
        .pk-friends-seeall:hover {
            background: rgba(255, 255, 255, 0.12);
            border-color: rgba(255, 255, 255, 0.28);
            color: #ffffff;
        }
        .pk-friends-stage { position: relative; }
        .pk-friends-row {
            display: flex;
            gap: 14px;
            overflow-x: auto;
            padding: 6px 2px 14px;
            scroll-behavior: smooth;
            scrollbar-width: none;
            -webkit-overflow-scrolling: touch;
            contain: layout style;
        }
        .pk-friends-row::-webkit-scrollbar { display: none; }
        .pk-friends-stage:hover .nf-carousel-arrow { opacity: 1; }
        .pk-friend-card {
            width: clamp(222px, 19.5vw, 266px);
            flex-shrink: 0;
            border-radius: 12px;
            overflow: hidden;
            background: #141414;
            border: 1px solid rgba(255, 255, 255, 0.08);
            display: flex;
            flex-direction: column;
            cursor: pointer;
            contain: layout style paint;
            transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), border-color 0.2s ease, box-shadow 0.2s ease;
        }
        .pk-friend-card.is-vip {
            background: linear-gradient(180deg, rgba(245, 181, 10, 0.08) 0%, #161411 38%, #121216 100%);
            border-color: rgba(245, 181, 10, 0.52);
            box-shadow: inset 0 1px 0 rgba(251, 191, 36, 0.28), 0 10px 24px rgba(0, 0, 0, 0.72);
        }
        .pk-friend-card:hover {
            transform: translateY(-3px);
            border-color: rgba(255, 255, 255, 0.28);
            box-shadow: 0 14px 30px rgba(0, 0, 0, 0.78);
        }
        .pk-friend-card.is-vip:hover {
            border-color: rgba(251, 191, 36, 0.9);
            box-shadow: 0 14px 34px rgba(245, 181, 10, 0.2), 0 14px 30px rgba(0, 0, 0, 0.86);
        }
        .pk-friend-card:focus-visible,
        .pk-friends-tab:focus-visible,
        .pk-friends-create-btn:focus-visible,
        .pk-friends-seeall:focus-visible,
        .pk-friend-action-btn:focus-visible {
            outline: 2px solid #ffffff;
            outline-offset: 2px;
        }
        .pk-friend-cover {
            height: 98px;
            position: relative;
            overflow: hidden;
            background-size: cover;
            background-position: center;
            background-color: #18181d;
            flex-shrink: 0;
        }
        .pk-friend-trailer-wrap {
            position: absolute;
            inset: 0;
            overflow: hidden;
            pointer-events: none;
            z-index: 0;
        }
        .pk-friend-trailer-wrap iframe {
            position: absolute;
            top: 50%;
            left: 50%;
            width: 145%;
            height: 205%;
            transform: translate(-50%, -50%);
            border: 0;
            pointer-events: none;
        }
        .pk-friend-cover-scrim {
            position: absolute;
            inset: 0;
            z-index: 1;
            background: linear-gradient(to bottom, rgba(0, 0, 0, 0.14) 0%, #141414 100%);
        }
        .pk-friend-card.is-vip .pk-friend-cover-scrim {
            background: linear-gradient(to bottom, rgba(245, 181, 10, 0.08) 0%, rgba(20, 17, 13, 0.96) 100%);
        }
        .pk-friend-meta-movie {
            color: #f4f4f5;
            font-weight: 600;
        }
        .pk-friend-vip-tag {
            position: absolute;
            top: 9px;
            left: 9px;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 3px 8px;
            border-radius: 5px;
            background: rgba(12, 10, 6, 0.86);
            border: 1px solid rgba(245, 181, 10, 0.65);
            color: #fbbf24;
            font-size: 10.5px;
            font-weight: 800;
            letter-spacing: 0.25px;
            z-index: 2;
        }
        .pk-friend-live-tag {
            position: absolute;
            top: 9px;
            right: 9px;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 3px 8px;
            border-radius: 5px;
            background: rgba(229, 9, 20, 0.92);
            color: #ffffff;
            font-size: 10.5px;
            font-weight: 700;
            letter-spacing: 0.2px;
            z-index: 2;
        }
        .pk-friend-body {
            padding: 0 14px 14px;
            margin-top: -28px;
            position: relative;
            z-index: 2;
            display: flex;
            flex-direction: column;
            flex: 1;
            gap: 8px;
        }
        .pk-friend-avatar-row {
            display: flex;
            align-items: flex-end;
            justify-content: space-between;
            gap: 8px;
        }
        .pk-friend-avatar-wrap {
            position: relative;
            width: 56px;
            height: 56px;
            flex-shrink: 0;
        }
        .pk-friend-avatar-inner {
            width: 100%;
            height: 100%;
            border-radius: 9999px;
            background: #141414;
            padding: 2.5px;
            overflow: hidden;
            border: 1px solid rgba(255, 255, 255, 0.14);
        }
        .pk-friend-card.is-vip .pk-friend-avatar-inner {
            border: 2px solid #f5b50a;
            box-shadow: 0 0 14px rgba(245, 181, 10, 0.35);
        }
        .pk-friend-avatar-inner img {
            width: 100%;
            height: 100%;
            border-radius: 9999px;
            object-fit: cover;
            display: block;
        }
        .pk-friend-avatar-border {
            position: absolute;
            inset: -18%;
            width: 136%;
            height: 136%;
            object-fit: contain;
            pointer-events: none;
            max-width: none;
        }
        .pk-friend-level-text {
            font-size: 11.5px;
            font-weight: 600;
            color: #a1a1aa;
            font-variant-numeric: tabular-nums;
            padding-bottom: 4px;
            white-space: nowrap;
        }
        .pk-friend-card.is-vip .pk-friend-level-text {
            color: #fde68a;
        }
        .pk-friend-identity { min-width: 0; }
        .pk-friend-name {
            font-size: 14.5px;
            font-weight: 700;
            color: #ffffff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            line-height: 1.3;
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .pk-friend-name span {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .pk-friend-card.is-vip .pk-friend-name {
            color: #fef3c7;
        }
        .pk-friend-name-crown {
            color: #f5b50a;
            font-size: 12px;
            flex-shrink: 0;
        }
        .pk-friend-meta {
            margin-top: 2px;
            font-size: 11.5px;
            color: #a1a1aa;
            font-weight: 500;
            font-variant-numeric: tabular-nums;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .pk-friend-meta-vip { color: #fbbf24; font-weight: 800; }
        .pk-friend-bio {
            font-size: 12px;
            line-height: 1.45;
            color: #d4d4d8;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
            min-height: 35px;
        }
        .pk-friend-bio.is-live { color: #fca5a5; font-weight: 600; }
        .pk-friend-footer {
            margin-top: auto;
            padding-top: 8px;
            border-top: 1px solid rgba(255, 255, 255, 0.06);
        }
        .pk-friend-card.is-vip .pk-friend-footer {
            border-top-color: rgba(245, 181, 10, 0.16);
        }
        .pk-friend-action-btn {
            width: 100%;
            min-height: 40px;
            padding: 8px 12px;
            border-radius: 8px;
            font-size: 12.5px;
            font-weight: 700;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            cursor: pointer;
            border: 1px solid transparent;
            text-decoration: none;
            white-space: nowrap;
            transition: background 0.16s ease, color 0.16s ease, border-color 0.16s ease;
        }
        .pk-friend-action-btn.is-add {
            background: rgba(255, 255, 255, 0.09);
            border-color: rgba(255, 255, 255, 0.12);
            color: #ffffff;
        }
        .pk-friend-card.is-vip .pk-friend-action-btn.is-add {
            background: rgba(245, 181, 10, 0.14);
            border-color: rgba(245, 181, 10, 0.42);
            color: #fde68a;
        }
        .pk-friend-action-btn.is-add:hover { background: #ffffff; color: #09090b; }
        .pk-friend-card.is-vip .pk-friend-action-btn.is-add:hover {
            background: #f5b50a;
            border-color: #fbbf24;
            color: #09090b;
        }
        .pk-friend-action-btn.is-live-join { background: #e50914; color: #ffffff; }
        .pk-friend-action-btn.is-live-join:hover { background: #f6121d; }
        .pk-friend-action-btn.is-friend {
            background: rgba(16, 185, 129, 0.14);
            border-color: rgba(16, 185, 129, 0.35);
            color: #6ee7b7;
        }
        .pk-friend-action-btn.is-friend:hover {
            background: rgba(16, 185, 129, 0.24);
            color: #a7f3d0;
        }
        .pk-friend-action-btn.is-accept { background: #10b981; color: #042f2e; }
        .pk-friend-action-btn.is-accept:hover { background: #34d399; }
        .pk-friend-action-btn.is-sent {
            background: #1c1c21;
            border-color: rgba(255, 255, 255, 0.08);
            color: #a1a1aa;
            cursor: default;
        }
        .pk-friends-empty {
            width: 100%;
            padding: 24px 18px;
            border-radius: 12px;
            background: #141414;
            border: 1px solid rgba(255, 255, 255, 0.08);
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 14px;
        }
        .pk-friends-empty-copy { display: flex; flex-direction: column; gap: 4px; }
        .pk-friends-empty-copy strong { font-size: 14px; color: #ffffff; }
        .pk-friends-empty-copy span { font-size: 12.5px; color: #a1a1aa; }
        .pk-friend-modal-overlay {
            position: fixed;
            inset: 0;
            z-index: 9998;
            background: rgba(0, 0, 0, 0.82);
            backdrop-filter: blur(8px);
            display: none;
            align-items: center;
            justify-content: center;
            padding: 16px;
        }
        .pk-friend-modal-overlay.open { display: flex; }
        .pk-friend-modal-card {
            width: 100%;
            max-width: 410px;
            border-radius: 16px;
            overflow: hidden;
            background: #141418;
            border: 1px solid rgba(255, 255, 255, 0.12);
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.85);
            position: relative;
        }
        .pk-friend-modal-card.is-vip {
            border-color: rgba(245, 181, 10, 0.58);
            box-shadow: 0 24px 64px rgba(245, 181, 10, 0.16), 0 20px 56px rgba(0, 0, 0, 0.88);
        }
        .pk-friend-modal-close {
            position: absolute;
            top: 12px;
            right: 12px;
            z-index: 4;
            width: 34px;
            height: 34px;
            border-radius: 9999px;
            background: rgba(0, 0, 0, 0.65);
            border: 1px solid rgba(255, 255, 255, 0.16);
            color: #ffffff;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
        }
        .pk-friend-modal-close:hover { background: rgba(255, 255, 255, 0.16); }
        .pk-friend-toast {
            position: fixed;
            bottom: 84px;
            right: 20px;
            z-index: 10005;
            background: #18181f;
            border: 1px solid rgba(255, 255, 255, 0.14);
            color: #ffffff;
            padding: 11px 16px;
            border-radius: 10px;
            font-size: 13px;
            font-weight: 600;
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.75);
            opacity: 0;
            transform: translateY(8px);
            pointer-events: none;
            transition: opacity 0.18s ease, transform 0.18s ease;
        }
        .pk-friend-toast.show { opacity: 1; transform: translateY(0); }
        @media (min-width: 1920px) {
            .pk-friends-title { font-size: 24px; }
            .pk-friend-card { width: 280px; }
        }
        @media (max-width: 768px) {
            .pk-friends-section { padding: 8px 14px 14px; }
            .pk-friends-title { font-size: 17px; }
            .pk-friends-subtitle { font-size: 12px; }
            .pk-friend-card { width: 214px; }
            .pk-friends-create-btn, .pk-friends-seeall { min-height: 40px; }
            .pk-friend-toast { left: 14px; right: 14px; bottom: 76px; text-align: center; }
        }
        html.pk-low-end .pk-friend-card { box-shadow: none !important; transition: none !important; }
        html.pk-low-end .pk-friend-modal-overlay {
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
        }`;

  const friendsSectionHtml = `
        <!-- ENCONTRE AMIGOS PARA ASSISTIR COM VOCÊ -->
        <section class="pk-friends-section" id="findFriendsSection" aria-label="Encontre amigos para assistir com você">
            <div class="pk-friends-header">
                <div class="pk-friends-heading-group">
                    <h2 class="pk-friends-title">Encontre amigos para assistir com você</h2>
                    <p class="pk-friends-subtitle" id="findFriendsSubtitle">Crie ou entre em uma sala PK Party</p>
                </div>
                <div class="pk-friends-controls">
                    <div class="pk-friends-tabs" role="tablist" aria-label="Filtrar membros">
                        <button type="button" class="pk-friends-tab active" data-ff-filter="all" onclick="window.setFindFriendsFilter('all')">Todos</button>
                        <button type="button" class="pk-friends-tab" data-ff-filter="live" onclick="window.setFindFriendsFilter('live')">Ao Vivo</button>
                        <button type="button" class="pk-friends-tab" data-ff-filter="vip" onclick="window.setFindFriendsFilter('vip')"><i class="fas fa-crown pk-tab-crown" aria-hidden="true"></i><span>VIP</span></button>
                    </div>
                    <button type="button" class="pk-friends-create-btn" onclick="window.openWpModal && window.openWpModal()">
                        <i class="fas fa-tv" aria-hidden="true"></i>
                        <span>Criar Sala</span>
                    </button>
                    <a href="amigos.html" class="pk-friends-seeall">
                        <span>Ver todos</span>
                        <i class="fas fa-arrow-right" aria-hidden="true"></i>
                    </a>
                </div>
            </div>
            <div class="pk-friends-stage">
                <div class="pk-friends-row" id="findFriendsRow">
                    <div class="skeleton" style="width: 240px; height: 224px; border-radius: 12px; flex-shrink: 0;"></div>
                    <div class="skeleton" style="width: 240px; height: 224px; border-radius: 12px; flex-shrink: 0;"></div>
                    <div class="skeleton" style="width: 240px; height: 224px; border-radius: 12px; flex-shrink: 0;"></div>
                    <div class="skeleton" style="width: 240px; height: 224px; border-radius: 12px; flex-shrink: 0;"></div>
                    <div class="skeleton" style="width: 240px; height: 224px; border-radius: 12px; flex-shrink: 0;"></div>
                </div>
                <button type="button" class="nf-carousel-arrow prev" onclick="window.scrollFindFriendsRow(-1)" aria-label="Anterior"><i class="fas fa-chevron-left"></i></button>
                <button type="button" class="nf-carousel-arrow next" onclick="window.scrollFindFriendsRow(1)" aria-label="Avançar"><i class="fas fa-chevron-right"></i></button>
            </div>
        </section>`;

  const friendsModalAndScriptHtml = `
    <!-- MEMBER PROFILE PREVIEW MODAL (ENCONTRE AMIGOS) -->
    <div id="pkFriendPreviewModal" class="pk-friend-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="pkFmName" onclick="window.closeFindFriendPreview()">
        <div class="pk-friend-modal-card" onclick="event.stopPropagation()">
            <button type="button" class="pk-friend-modal-close" onclick="window.closeFindFriendPreview()" aria-label="Fechar">
                <i class="fas fa-times"></i>
            </button>
            <div id="pkFmBanner" style="height: 112px; background-size: cover; background-position: center; background-color: #18181f; position: relative;">
                <div style="position: absolute; inset: 0; background: linear-gradient(to bottom, rgba(0,0,0,0.15) 0%, #141418 100%);"></div>
            </div>
            <div style="padding: 0 22px 22px; margin-top: -36px; position: relative; z-index: 2;">
                <div style="display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 12px;">
                    <div style="position: relative; width: 72px; height: 72px; flex-shrink: 0;">
                        <div style="width: 100%; height: 100%; border-radius: 9999px; background: #141418; padding: 3px; overflow: hidden; border: 1px solid rgba(255,255,255,0.18);">
                            <img id="pkFmAvatar" src="" alt="" referrerpolicy="no-referrer" style="width: 100%; height: 100%; border-radius: 9999px; object-fit: cover;">
                        </div>
                        <img id="pkFmBorder" src="" alt="" referrerpolicy="no-referrer" style="position: absolute; inset: -18%; width: 136%; height: 136%; object-fit: contain; pointer-events: none; display: none;">
                    </div>
                    <span id="pkFmMetaTop" style="font-size: 12px; color: #a1a1aa; font-weight: 600; font-variant-numeric: tabular-nums;"></span>
                </div>
                <h3 id="pkFmName" style="font-size: 18px; font-weight: 800; color: #ffffff; margin-bottom: 2px;"></h3>
                <p id="pkFmHandle" style="font-size: 12.5px; color: #a1a1aa; margin-bottom: 10px;"></p>
                <p id="pkFmBio" style="font-size: 13px; color: #d4d4d8; line-height: 1.5; margin-bottom: 16px;"></p>
                <div style="display: flex; gap: 10px;">
                    <button type="button" id="pkFmActionBtn" class="pk-friend-action-btn is-add" style="flex: 1;"></button>
                    <a href="amigos.html" class="pk-friends-seeall" style="min-height: 40px;">Comunidade</a>
                </div>
            </div>
        </div>
    </div>
    <div id="pkFriendToast" class="pk-friend-toast" role="status" aria-live="polite"></div>
    <script type="module" src="/findFriendsSection.js"></script>`;

  return {
    name: 'pk-find-friends-home',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'index.html' || html.includes('id="findFriendsSection"')) return html;

        let out = html.replace('</style>\n</head>', `${friendsCss}\n    </style>\n</head>`);
        if (out === html) {
          out = html.replace('</head>', `<style>${friendsCss}</style>\n</head>`);
        }
        out = out.replace(
          '<!-- SEÇÕES PRINCIPAIS E CARROSSÉIS (Preserved 100%) -->',
          `${friendsSectionHtml}\n\n        <!-- SEÇÕES PRINCIPAIS E CARROSSÉIS (Preserved 100%) -->`
        );
        out = out.replace('</body>', `${friendsModalAndScriptHtml}\n</body>`);
        return out;
      },
    },
  };
}

function pkRemoveMoreLiveChannelsPlugin() {
  return {
    name: 'pk-remove-more-live-channels',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string) {
        if (!html.includes('id="nfMoreWrap"')) return html;
        return html.replace(
          /(<div[^>]*\bid="nfMoreWrap"[^>]*>[\s\S]*?<div[^>]*class="nf-dropdown-menu[^"]*"[^>]*>)([\s\S]*?)(<\/div>)/i,
          (_full, openPart: string, menuBody: string, closeDiv: string) =>
            openPart +
            menuBody.replace(/\s*<a\b[^>]*\bhref="canais\.html"[^>]*>[\s\S]*?<\/a>/i, '') +
            closeDiv
        );
      },
    },
  };
}

function pkRemoveNatalSpotlightPlugin() {
  return {
    name: 'pk-remove-natal-spotlight',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'index.html') return html;

        return html.replace(
          /<div class="xmas-spotlight-card">[\s\S]*?(?=<div class="xmas-row-header">)/,
          ''
        );
      },
    },
  };
}

function pkEnsureReplacedIndexPlugin() {
  const OLD_INDEX_SHA256 = '38284254c6a1156e93d6705c81cf9fdcb6582d5814cf5a3679c4db0b24c6c201';
  const snapshotPath = path.resolve(__dirname, 'scripts/index.snapshot.html');
  const fallbackSourcePath = path.resolve(__dirname, 'public/assets/aistudio/Paste_December_07__2026_-_8_01PM_0d6970b8');
  const getSourcePath = () => (fs.existsSync(snapshotPath) ? snapshotPath : fallbackSourcePath);
  const indexPath = path.resolve(__dirname, 'index.html');
  const syncIfReverted = () => {
    try {
      const sourcePath = getSourcePath();
      if (!fs.existsSync(sourcePath) || !fs.existsSync(indexPath)) return;
      const cur = fs.readFileSync(indexPath, 'utf8').replace(/\r\n/g, '\n');
      const curHash = crypto.createHash('sha256').update(cur).digest('hex');
      if (curHash === OLD_INDEX_SHA256) {
        fs.writeFileSync(indexPath, fs.readFileSync(sourcePath, 'utf8'), 'utf8');
      }
    } catch {}
  };
  syncIfReverted();
  return {
    name: 'pk-ensure-replaced-index',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'index.html') return html;
        const hash = crypto.createHash('sha256').update(html.replace(/\r\n/g, '\n')).digest('hex');
        const sourcePath = getSourcePath();
        if (hash === OLD_INDEX_SHA256 && fs.existsSync(sourcePath)) {
          const nextHtml = fs.readFileSync(sourcePath, 'utf8');
          try {
            fs.writeFileSync(indexPath, nextHtml, 'utf8');
          } catch {}
          return nextHtml;
        }
        return html;
      },
    },
  };
}

function pkEnsureReplacedCatalogoPlugin() {
  const OLD_CATALOGO_SHA256 = 'e8da2d70df787c35b6cbf1a7b194cb11febf93970d3d2bfc79c902d4fbd71495';
  const sourcePath = path.resolve(__dirname, 'public/assets/aistudio/Paste_December_08__2026_-_2_28PM_3c330c5b');
  const catalogoPath = path.resolve(__dirname, 'catalogo.html');
  const syncIfReverted = () => {
    try {
      if (!fs.existsSync(sourcePath) || !fs.existsSync(catalogoPath)) return;
      const cur = fs.readFileSync(catalogoPath, 'utf8').replace(/\r\n/g, '\n');
      const curHash = crypto.createHash('sha256').update(cur).digest('hex');
      if (curHash === OLD_CATALOGO_SHA256) {
        fs.writeFileSync(catalogoPath, fs.readFileSync(sourcePath));
      }
    } catch {}
  };
  syncIfReverted();
  return {
    name: 'pk-ensure-replaced-catalogo',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        if (rawBase.toLowerCase() !== 'catalogo.html') return html;
        const hash = crypto.createHash('sha256').update(html.replace(/\r\n/g, '\n')).digest('hex');
        if (hash === OLD_CATALOGO_SHA256 && fs.existsSync(sourcePath)) {
          const nextHtml = fs.readFileSync(sourcePath, 'utf8');
          try {
            fs.writeFileSync(catalogoPath, fs.readFileSync(sourcePath));
          } catch {}
          return nextHtml;
        }
        return html;
      },
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [pkEnsureReplacedIndexPlugin(), pkEnsureReplacedCatalogoPlugin(), pkCatalogClientPlugin(), pkCatalogBridgePlugin(), pkShimmerGatePlugin(), pkFindFriendsPlugin(), pkCourseBannerPlugin(), pkRemoveMoreLiveChannelsPlugin(), pkRemoveNatalSpotlightPlugin(), pkPlayerMp4FixPlugin(), pkPlayerNetflixAdPlugin(), pkPkPartyEnhancementsPlugin(), react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    build: {
      rollupOptions: {
        input: getHtmlInputs(),
      },
    },
  };
});
