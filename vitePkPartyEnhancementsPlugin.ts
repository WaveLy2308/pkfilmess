import path from 'path';

export function pkPkPartyEnhancementsPlugin() {
  const enhancementsCss = `
    <style id="pkPartyEnhancementsCss">
        /* Buffering Spinner & Autoplay Play Overlay */
        #pkPartyBufferingSpinner {
            pointer-events: none;
        }
        #autoplayPlayOverlay {
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
        }

        /* Embed-only compact popup + fullscreen controls */
        #customControls.pk-embed-controls-mode {
            justify-content: flex-end !important;
            background: transparent !important;
            pointer-events: none !important;
            padding: 10px 12px !important;
        }
        #customControls.pk-embed-controls-mode #playBtn,
        #customControls.pk-embed-controls-mode #timeline,
        #customControls.pk-embed-controls-mode #timeDisplay {
            display: none !important;
        }
        #customControls.pk-embed-controls-mode #popupVideoBtn,
        #customControls.pk-embed-controls-mode #fullscreenBtn {
            pointer-events: auto !important;
            background: rgba(10, 10, 14, 0.78) !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
        }

        /* Floating Real-Time Synced Mini-Player Popup Fallback */
        #playerAreaContainer.pk-popup-miniplayer {
            position: fixed !important;
            right: 20px !important;
            bottom: 20px !important;
            left: auto !important;
            top: auto !important;
            width: 360px !important;
            max-width: calc(100vw - 24px) !important;
            height: auto !important;
            aspect-ratio: 16 / 9 !important;
            z-index: 9500 !important;
            border-radius: 14px !important;
            border: 1px solid rgba(255, 255, 255, 0.22) !important;
            box-shadow: 0 20px 50px rgba(0, 0, 0, 0.88) !important;
            cursor: grab;
            touch-action: none !important;
            overflow: hidden !important;
        }
        #playerAreaContainer.pk-popup-miniplayer:active {
            cursor: grabbing;
        }
        #playerAreaContainer.pk-popup-miniplayer #playerTopOverlay {
            padding: 6px 8px !important;
        }
        #playerAreaContainer.pk-popup-miniplayer #topOverlayTitle,
        #playerAreaContainer.pk-popup-miniplayer #playerProfileOverlayBtn,
        #playerAreaContainer.pk-popup-miniplayer #topOverlayProfileAvatar,
        #playerAreaContainer.pk-popup-miniplayer #playerTvCastBtn,
        #playerAreaContainer.pk-popup-miniplayer #playerChatToggleBtn {
            display: none !important;
        }
        #playerAreaContainer.pk-popup-miniplayer #customControls {
            padding: 6px 8px !important;
            gap: 6px !important;
        }
        #playerAreaContainer.pk-popup-miniplayer #timeDisplay {
            display: none !important;
        }
        #exitMiniPopupBtn {
            position: absolute;
            top: 8px;
            right: 8px;
            z-index: 45;
            min-height: 28px;
            padding: 4px 10px;
            border-radius: 999px;
            background: rgba(15, 15, 20, 0.88);
            border: 1px solid rgba(255, 255, 255, 0.25);
            color: #ffffff;
            font-size: 10px;
            font-weight: 800;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            cursor: pointer;
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.7);
        }
        #exitMiniPopupBtn.hidden {
            display: none !important;
        }

        /* Chat User-Banner Wallpaper (Mobile & PC) */
        #mobileChatWallpaper {
            display: none;
            position: absolute;
            inset: 0;
            z-index: 0;
            pointer-events: none;
            background-size: cover;
            background-position: center;
            background-repeat: no-repeat;
            opacity: 0;
            transform: translateZ(0);
            will-change: transform;
        }
        #mobileChatWallpaper.has-wallpaper {
            display: block;
            opacity: 1;
        }
        #mobileChatWallpaper::after {
            content: '';
            position: absolute;
            inset: 0;
            background: linear-gradient(180deg, rgba(9, 9, 11, 0.70) 0%, rgba(9, 9, 11, 0.78) 55%, rgba(9, 9, 11, 0.90) 100%);
        }
        #mainChatColumn {
            position: relative !important;
        }
        #mainChatColumn > *:not(#mobileChatWallpaper):not(#mainChatOverlay):not(#chatBlurOverlay) {
            position: relative;
            z-index: 2;
        }
        #chatMessages {
            position: relative;
            z-index: 1 !important;
            overscroll-behavior: contain;
        }
        #chatReplyBar,
        #quickReactionsBar,
        #voiceChannelBar,
        #mainChatForm {
            position: relative;
            z-index: 3 !important;
        }
        @media (max-width: 768px) {
            body.in-room-mobile #mainChatColumn {
                position: relative !important;
                contain: layout style;
            }

            /* Mobile & iOS Safari Keyboard Compatibility */
            html.pk-ios-room-locked {
                overflow: hidden !important;
                height: 100% !important;
                overscroll-behavior: none !important;
            }
            body.in-room-mobile {
                overflow: hidden !important;
                position: fixed !important;
                inset: 0 !important;
                width: 100% !important;
                height: 100% !important;
                overscroll-behavior: none !important;
            }
            body.in-room-mobile.ios-keyboard-active .nf-header {
                display: none !important;
            }
            body.in-room-mobile.ios-keyboard-active #activeRoomView {
                z-index: 1050 !important;
                top: var(--vv-offset-top, 0px) !important;
                height: var(--visual-viewport-height, 100dvh) !important;
                max-height: var(--visual-viewport-height, 100dvh) !important;
                padding: 0 !important;
            }
            body.in-room-mobile.ios-keyboard-active #playerAreaContainer:not(.pk-popup-miniplayer) {
                max-height: var(--mobile-player-max-h, 160px) !important;
                height: var(--mobile-player-max-h, 160px) !important;
                aspect-ratio: auto !important;
                transition: none !important;
            }
            body.in-room-mobile.ios-keyboard-active #activeRoomView > div:first-child > div:last-child {
                display: none !important;
            }
            body.in-room-mobile #mainChatForm {
                padding-bottom: max(0.5rem, env(safe-area-inset-bottom, 0px)) !important;
            }
            body.in-room-mobile.ios-keyboard-active #mainChatForm {
                padding-bottom: 0.45rem !important;
            }
            #chatInput, #sideChatInput {
                scrollbar-width: none;
                -ms-overflow-style: none;
            }
            #chatInput::-webkit-scrollbar, #sideChatInput::-webkit-scrollbar {
                display: none;
            }

            /* Mobile Mini-Player Popup overrides over sticky mobile player */
            body.in-room-mobile #playerAreaContainer.pk-popup-miniplayer {
                position: fixed !important;
                width: 232px !important;
                max-width: calc(100vw - 20px) !important;
                height: auto !important;
                max-height: none !important;
                aspect-ratio: 16 / 9 !important;
                top: auto !important;
                left: auto !important;
                right: 12px !important;
                bottom: 80px !important;
                z-index: 9500 !important;
                border-radius: 12px !important;
                border: 1px solid rgba(255, 255, 255, 0.25) !important;
            }
            body.in-room-mobile.pk-miniplayer-active #activeRoomView > div:first-child {
                height: 0 !important;
                min-height: 0 !important;
                margin: 0 !important;
                padding: 0 !important;
                overflow: visible !important;
            }
            body.in-room-mobile.pk-miniplayer-active #activeRoomView > div:first-child > div:last-child {
                display: none !important;
            }
        }
    </style>`;

  const playerOverlaysHtml = `
                            <!-- Video Buffering Spinner -->
                            <div id="pkPartyBufferingSpinner" class="hidden absolute inset-0 z-20 flex items-center justify-center bg-black/45">
                                <div class="w-10 h-10 rounded-full border-3 border-white/20 border-t-[#e50914] animate-spin"></div>
                            </div>

                            <!-- Autoplay Blocked / Tap to Play Overlay -->
                            <button id="autoplayPlayOverlay" type="button" class="hidden absolute inset-0 z-30 flex flex-col items-center justify-center gap-2.5 bg-black/65 text-white cursor-pointer">
                                <span class="w-14 h-14 rounded-full bg-[#e50914] hover:bg-[#f6121d] flex items-center justify-center shadow-[0_0_25px_rgba(229,9,20,0.65)] transition transform active:scale-95">
                                    <i class="fas fa-play text-lg ml-0.5"></i>
                                </span>
                                <span class="text-xs font-extrabold uppercase tracking-wider px-3 py-1 rounded-full bg-black/75 border border-white/20">Toque para assistir sincronizado</span>
                            </button>`;

  const popupVideoBtnHtml = `<button id="popupVideoBtn" type="button" class="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition flex-shrink-0 cursor-pointer" title="Assistir em Popup sincronizado" aria-label="Assistir em Popup sincronizado" aria-pressed="false">
                                    <svg viewBox="0 0 24 24" class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <rect x="2" y="4" width="20" height="15" rx="2.5"></rect>
                                        <rect x="11" y="10" width="9" height="6.5" rx="1.2" fill="currentColor" stroke="none"></rect>
                                    </svg>
                                </button>`;

  const exitMiniPopupBtnHtml = `<button id="exitMiniPopupBtn" type="button" class="hidden" title="Voltar player ao normal" aria-label="Restaurar player">
                                    <i class="fas fa-expand-alt text-[10px]"></i>
                                    <span>Restaurar</span>
                                </button>`;

  const sideQuickReactionsReplacement = `<!-- Side Chat Quick Reactions & Stickers Bar -->
                            <div id="sideQuickReactionsBar" class="px-2.5 py-1.5 border-t border-white/10 bg-zinc-950/95 flex flex-col gap-1 flex-shrink-0 hidden">
                                <div class="flex items-center justify-between text-[10px] text-gray-400 font-semibold px-0.5">
                                    <span class="flex items-center gap-1 text-[#6A5ACD] font-bold"><i class="fas fa-magic"></i> Reações e Figurinhas:</span>
                                    <button id="closeSideReactionsBtn" type="button" class="w-5 h-5 rounded-full hover:bg-white/10 text-gray-400 hover:text-white flex items-center justify-center transition cursor-pointer" title="Fechar Reações">
                                        <i class="fas fa-times text-[10px]"></i>
                                    </button>
                                </div>
                                <div class="flex items-center gap-1.5 overflow-x-auto py-1 scrollbar-none">
                                    <button type="button" class="quick-reaction-btn px-2 py-1 bg-zinc-900/90 hover:bg-[#6A5ACD]/20 rounded-xl border border-white/10 transition flex-shrink-0 cursor-pointer text-sm shadow" data-reaction="❤️">❤️</button>
                                    <button type="button" class="quick-reaction-btn px-2 py-1 bg-zinc-900/90 hover:bg-[#6A5ACD]/20 rounded-xl border border-white/10 transition flex-shrink-0 cursor-pointer text-sm shadow" data-reaction="🔥">🔥</button>
                                    <button type="button" class="quick-reaction-btn px-2 py-1 bg-zinc-900/90 hover:bg-[#6A5ACD]/20 rounded-xl border border-white/10 transition flex-shrink-0 cursor-pointer text-sm shadow" data-reaction="🍿">🍿</button>
                                    <button type="button" class="quick-reaction-btn px-2 py-1 bg-zinc-900/90 hover:bg-[#6A5ACD]/20 rounded-xl border border-white/10 transition flex-shrink-0 cursor-pointer text-sm shadow" data-reaction="😂">😂</button>
                                    <button type="button" class="quick-reaction-btn px-2 py-1 bg-zinc-900/90 hover:bg-[#6A5ACD]/20 rounded-xl border border-white/10 transition flex-shrink-0 cursor-pointer text-sm shadow" data-reaction="👏">👏</button>
                                    <button type="button" class="quick-reaction-btn px-2 py-1 bg-zinc-900/90 hover:bg-[#6A5ACD]/20 rounded-xl border border-white/10 transition flex-shrink-0 cursor-pointer text-sm shadow" data-reaction="🎉">🎉</button>
                                </div>
                            </div>`;

  const sideToggleBtnHtml = `<button id="sideToggleReactionsBtn" type="button" aria-expanded="false" class="h-9 w-9 rounded-xl bg-zinc-950 border border-white/15 flex items-center justify-center text-sky-400 hover:text-sky-300 transition cursor-pointer flex-shrink-0" title="Reações e Figurinhas">
                                    <i class="fas fa-magic text-xs"></i>
                                </button>`;

  const leavePartyModalHtml = `
    <!-- LEAVE PARTY CONFIRMATION MODAL -->
    <div id="leavePartyConfirmModal" role="dialog" aria-modal="true" aria-labelledby="leavePartyConfirmTitle" class="fixed inset-0 bg-black/80 backdrop-blur-md z-[12000] hidden items-center justify-center p-4">
        <div class="w-full max-w-sm bg-[#141418] border border-white/15 rounded-2xl p-5 shadow-[0_24px_60px_rgba(0,0,0,0.9)] flex flex-col gap-4">
            <div class="flex items-start gap-3">
                <div class="w-10 h-10 rounded-xl bg-[#e50914]/15 border border-[#e50914]/35 text-[#e50914] flex items-center justify-center flex-shrink-0 text-base">
                    <i class="fas fa-sign-out-alt"></i>
                </div>
                <div class="min-w-0">
                    <h3 id="leavePartyConfirmTitle" class="text-base font-extrabold text-white leading-snug">Você deseja sair da party?</h3>
                    <p class="text-xs text-zinc-400 mt-1 leading-relaxed">Você será desconectado da transmissão sincronizada e do chat desta sala.</p>
                </div>
            </div>
            <div class="flex items-center justify-end gap-2.5 pt-1">
                <button id="cancelLeavePartyBtn" type="button" class="min-h-[40px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 text-xs font-bold text-white transition cursor-pointer">
                    Cancelar
                </button>
                <button id="confirmLeavePartyBtn" type="button" class="min-h-[40px] px-5 py-2 rounded-xl bg-[#e50914] hover:bg-[#f6121d] text-xs font-extrabold text-white shadow-lg shadow-[#e50914]/25 transition cursor-pointer">
                    Sair
                </button>
            </div>
        </div>
    </div>
    <script type="module" src="/pkpartyEnhancements.js"></script>`;

  return {
    name: 'pk-pkparty-enhancements',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'pkparty.html' || html.includes('id="pkPartyEnhancementsCss"')) {
          return html;
        }

        let out = html;

        // 0. Remove src="" on #mainIframe so hidden iframe never loads pkparty.html recursively
        out = out.replace(
          '<iframe id="mainIframe" src="" ',
          '<iframe id="mainIframe" '
        );

        // 1. Inject CSS into <head>
        out = out.replace('</head>', `${enhancementsCss}\n</head>`);

        // 2. Inject buffering spinner & autoplay play overlay inside #playerMediaWrapper
        out = out.replace(
          '<!-- Fullscreen hover zones for showing/hiding controls when using iframes -->',
          `${playerOverlaysHtml}\n\n                            <!-- Fullscreen hover zones for showing/hiding controls when using iframes -->`
        );

        // 3. Inject #exitMiniPopupBtn inside #playerAreaContainer
        out = out.replace(
          '<!-- Side Chat Split View Panel (Right Side in Fullscreen & Normal View) -->',
          `${exitMiniPopupBtnHtml}\n\n                        <!-- Side Chat Split View Panel (Right Side in Fullscreen & Normal View) -->`
        );

        // 4. Add Popup / PiP button right beside #fullscreenBtn inside #customControls
        out = out.replace(
          '<button id="fullscreenBtn"',
          `${popupVideoBtnHtml}\n                                <button id="fullscreenBtn"`
        );

        // 5. Hide #quickReactionsBar by default and set aria-expanded="false" on toggle button
        out = out.replace(
          '<div id="quickReactionsBar" class="px-2.5 py-1.5 border-t border-white/5 bg-zinc-950/90 flex flex-col gap-1 flex-shrink-0 transition-all duration-300">',
          '<div id="quickReactionsBar" class="px-2.5 py-1.5 border-t border-white/5 bg-zinc-950/90 flex flex-col gap-1 flex-shrink-0 transition-all duration-300 hidden">'
        );
        out = out.replace(
          '<button id="toggleReactionsBtn" type="button"',
          '<button id="toggleReactionsBtn" type="button" aria-expanded="false"'
        );

        // 6. Replace always-visible side-chat emoji bar with collapsible #sideQuickReactionsBar + add #sideToggleReactionsBtn
        out = out.replace(
          /<!-- Side Chat Quick Emoji Reactions Bar -->[\s\S]*?<\/div>\s*\n\s*(?=<!-- Side Voice Channel Status)/,
          `${sideQuickReactionsReplacement}\n\n                            `
        );
        out = out.replace(
          '<button id="openSidePollBtn"',
          `${sideToggleBtnHtml}\n                                <button id="openSidePollBtn"`
        );

        // 7. Add #mobileChatWallpaper inside #mainChatColumn
        out = out.replace(
          '<!-- Overlay for main chat when side chat is open -->',
          `<div id="mobileChatWallpaper" aria-hidden="true"></div>\n                    <!-- Overlay for main chat when side chat is open -->`
        );

        // 8. Allow schemeless IP/port URLs in #customUrlInput
        out = out.replace(
          'id="customUrlInput" type="url"',
          'id="customUrlInput" type="text" inputmode="url"'
        );

        // 9. Add #leavePartyConfirmModal and pkpartyEnhancements module before </body>
        out = out.replace('</body>', `${leavePartyModalHtml}\n</body>`);

        return out;
      },
    },
  };
}
