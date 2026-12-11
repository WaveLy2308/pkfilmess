import path from 'path';

export function pkPlayerNetflixAdPlugin() {
  const playerFixedAndAdCss = `
        /* ==================== NETFLIX FULL-VIEWPORT FIXED LAYOUT, EPISODES GALLERY & PK ACADEMY AD ==================== */
        html, body {
            overflow: hidden !important;
            width: 100vw !important;
            max-width: 100vw !important;
            height: 100vh !important;
            height: 100dvh !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #000000 !important;
            font-family: 'Plus Jakarta Sans', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif !important;
            touch-action: manipulation !important;
        }
        :root {
            --accent-color: #e50914;
        }
        .main-wrapper {
            position: fixed !important;
            inset: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            height: 100dvh !important;
            min-height: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
            background: #000000 !important;
        }
        .player-viewport {
            position: relative !important;
            width: 100% !important;
            height: 100% !important;
            max-height: 100dvh !important;
            flex: 1 1 auto !important;
            background: #000000 !important;
            overflow: hidden !important;
        }
        #nativeVideo {
            width: 100%;
            height: 100%;
            object-fit: contain;
            background: #000000;
        }
        #episodesSection,
        footer {
            display: none !important;
        }

        .player-bottom-wrapper {
            padding: 0 40px 26px 40px;
            gap: 14px;
        }
        .player-top-bar {
            gap: 16px;
            max-width: 100%;
            box-sizing: border-box;
        }
        .player-top-bar > div:first-child {
            min-width: 0;
            flex: 1 1 auto;
        }
        .player-top-bar > div:last-child,
        .back-btn,
        .brand-logo-pk {
            flex-shrink: 0;
        }
        .meta-info {
            min-width: 0;
            flex: 1 1 auto;
            max-width: min(68vw, 720px);
            overflow: hidden;
        }
        .meta-title {
            display: block;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .controls-row {
            justify-content: flex-start !important;
            margin-bottom: 4px;
            gap: 12px;
        }
        @media (max-width: 768px) {
            .meta-info {
                max-width: calc(100vw - 140px);
            }
            .player-bottom-wrapper {
                padding: 0 18px 18px 18px !important;
                gap: 10px;
            }
        }

        /* Top-Left 5-Second Pre-Ad Countdown Notice (visible even when controls are hidden) */
        .pk-pre-ad-notice {
            position: absolute;
            top: 26px;
            left: 40px;
            z-index: 46;
            display: none;
            align-items: center;
            gap: 12px;
            padding: 9px 14px;
            border-radius: 10px;
            background: rgba(10, 12, 18, 0.86);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.16);
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.6);
            pointer-events: none;
            user-select: none;
            animation: pkPreNoticeIn 0.24s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes pkPreNoticeIn {
            from { opacity: 0; transform: translateY(-6px); }
            to { opacity: 1; transform: translateY(0); }
        }
        .pk-pre-ad-text {
            font-size: 13px;
            font-weight: 600;
            color: #f4f4f5;
            letter-spacing: 0.01em;
            white-space: nowrap;
        }
        .pk-pre-ad-timer {
            display: inline-flex;
            align-items: center;
            gap: 8px;
        }
        .pk-pre-ad-secs {
            font-size: 13.5px;
            font-weight: 800;
            color: #ffffff;
            font-variant-numeric: tabular-nums;
            min-width: 20px;
            text-align: right;
        }
        .pk-pre-ad-ring {
            width: 24px;
            height: 24px;
            transform: rotate(-90deg);
            display: block;
            flex-shrink: 0;
        }
        .pk-pre-ad-ring-bg {
            fill: none;
            stroke: rgba(255, 255, 255, 0.22);
            stroke-width: 2.75;
        }
        .pk-pre-ad-ring-fg {
            fill: none;
            stroke: #e50914;
            stroke-width: 2.75;
            stroke-linecap: round;
            stroke-dasharray: 69.115;
            stroke-dashoffset: 0;
        }
        body.ad-countdown-active .brand-logo-pk {
            opacity: 0 !important;
            pointer-events: none !important;
            transition: opacity 0.2s ease !important;
        }
        body.ad-countdown-active .player-top-bar {
            padding-top: 84px !important;
            transition: padding-top 0.22s ease;
        }
        @media (max-width: 768px) {
            .pk-pre-ad-notice {
                top: 16px;
                left: 18px;
                padding: 8px 12px;
                gap: 10px;
            }
            .pk-pre-ad-text {
                font-size: 12px;
            }
            .pk-pre-ad-secs {
                font-size: 12.5px;
            }
            .pk-pre-ad-ring {
                width: 22px;
                height: 22px;
            }
            body.ad-countdown-active .player-top-bar {
                padding-top: 68px !important;
            }
        }

        /* Netflix-Style Season Episodes Hover Gallery (beside PiP) */
        .episodes-gallery-wrap {
            position: relative;
            display: none;
            align-items: center;
            justify-content: center;
        }
        .episodes-gallery-btn svg {
            width: 20px;
            height: 20px;
            display: block;
        }
        .episodes-gallery-panel {
            position: absolute;
            bottom: calc(100% + 14px);
            right: -40px;
            width: min(440px, calc(100vw - 28px));
            background: rgba(14, 14, 18, 0.96);
            backdrop-filter: blur(18px);
            -webkit-backdrop-filter: blur(18px);
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 10px;
            box-shadow: 0 24px 64px rgba(0, 0, 0, 0.88);
            opacity: 0;
            visibility: hidden;
            pointer-events: none;
            transform: translateY(8px) scale(0.985);
            transform-origin: bottom right;
            transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), visibility 0.18s ease;
            z-index: 80;
            overflow: hidden;
        }
        .episodes-gallery-wrap.open .episodes-gallery-panel {
            opacity: 1;
            visibility: visible;
            pointer-events: auto;
            transform: translateY(0) scale(1);
        }
        .episodes-gallery-header {
            padding: 14px 16px 10px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.08);
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .episodes-gallery-title-row {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 12px;
        }
        .episodes-gallery-series {
            font-size: 14px;
            font-weight: 800;
            color: #ffffff;
            letter-spacing: -0.01em;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .episodes-gallery-season-label {
            font-size: 12px;
            font-weight: 600;
            color: #a1a1aa;
            white-space: nowrap;
            flex-shrink: 0;
        }
        .episodes-gallery-seasons {
            display: flex;
            align-items: center;
            gap: 14px;
            overflow-x: auto;
            scrollbar-width: none;
        }
        .episodes-gallery-seasons::-webkit-scrollbar {
            display: none;
        }
        .episodes-season-tab {
            background: none;
            border: none;
            border-bottom: 2px solid transparent;
            padding: 4px 2px 6px;
            font-family: inherit;
            font-size: 12px;
            font-weight: 700;
            color: #a1a1aa;
            cursor: pointer;
            white-space: nowrap;
            transition: color 0.15s ease, border-color 0.15s ease;
        }
        .episodes-season-tab:hover {
            color: #ffffff;
        }
        .episodes-season-tab.active {
            color: #ffffff;
            border-bottom-color: #e50914;
        }
        .episodes-gallery-list {
            max-height: min(390px, 54dvh);
            overflow-y: auto;
            padding: 8px;
            display: flex;
            flex-direction: column;
            gap: 4px;
            scrollbar-width: thin;
            scrollbar-color: rgba(255, 255, 255, 0.24) transparent;
        }
        .episodes-gallery-list::-webkit-scrollbar {
            width: 5px;
        }
        .episodes-gallery-list::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.24);
            border-radius: 999px;
        }
        .ep-gallery-item {
            display: flex;
            align-items: center;
            gap: 12px;
            padding: 8px;
            border-radius: 7px;
            cursor: pointer;
            text-align: left;
            background: transparent;
            border: none;
            width: 100%;
            color: inherit;
            font-family: inherit;
            transition: background 0.15s ease;
        }
        .ep-gallery-item:hover {
            background: rgba(255, 255, 255, 0.08);
        }
        .ep-gallery-item.active {
            background: rgba(255, 255, 255, 0.12);
        }
        .ep-gallery-thumb-box {
            position: relative;
            width: 126px;
            height: 71px;
            border-radius: 5px;
            overflow: hidden;
            flex-shrink: 0;
            background: #18181b;
        }
        .ep-gallery-thumb {
            width: 100%;
            height: 100%;
            object-fit: cover;
            display: block;
            transition: transform 0.25s ease;
        }
        .ep-gallery-item:hover .ep-gallery-thumb {
            transform: scale(1.05);
        }
        .ep-gallery-play-badge {
            position: absolute;
            inset: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            background: rgba(0, 0, 0, 0.36);
            opacity: 0;
            transition: opacity 0.15s ease;
        }
        .ep-gallery-item:hover .ep-gallery-play-badge,
        .ep-gallery-item.active .ep-gallery-play-badge {
            opacity: 1;
        }
        .ep-gallery-play-circle {
            width: 30px;
            height: 30px;
            border-radius: 50%;
            background: rgba(0, 0, 0, 0.72);
            border: 1.5px solid #ffffff;
            color: #ffffff;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 10px;
        }
        .ep-gallery-progress-track {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            height: 3px;
            background: rgba(255, 255, 255, 0.25);
        }
        .ep-gallery-progress-fill {
            height: 100%;
            background: #e50914;
        }
        .ep-gallery-info {
            min-width: 0;
            flex: 1 1 auto;
            display: flex;
            flex-direction: column;
            gap: 4px;
        }
        .ep-gallery-top {
            display: flex;
            align-items: baseline;
            justify-content: space-between;
            gap: 8px;
        }
        .ep-gallery-name {
            font-size: 13px;
            font-weight: 700;
            color: #ffffff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        .ep-gallery-duration {
            font-size: 11px;
            font-weight: 600;
            color: #a1a1aa;
            font-variant-numeric: tabular-nums;
            flex-shrink: 0;
        }
        .ep-gallery-overview {
            font-size: 11.5px;
            line-height: 1.38;
            color: #a1a1aa;
            display: -webkit-box;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
            overflow: hidden;
        }
        .ep-gallery-playing-label {
            font-size: 10.5px;
            font-weight: 700;
            letter-spacing: 0.04em;
            text-transform: uppercase;
            color: #e50914;
        }
        @media (max-width: 768px) {
            .episodes-gallery-panel {
                right: -28px;
                width: min(350px, calc(100vw - 24px));
            }
            .ep-gallery-thumb-box {
                width: 104px;
                height: 59px;
            }
        }

        /* Quero Aprender Button (replaces Pular Abertura during PK Academy Ad) */
        .ad-learn-btn {
            display: none;
            align-items: center;
            justify-content: center;
            gap: 10px;
            min-height: 44px;
            padding: 0 24px;
            border-radius: 6px;
            background: #ffffff;
            color: #09090b;
            border: 1px solid rgba(255, 255, 255, 0.92);
            font-family: 'Plus Jakarta Sans', sans-serif;
            font-size: 14px;
            font-weight: 800;
            letter-spacing: -0.01em;
            text-decoration: none;
            white-space: nowrap;
            cursor: pointer;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.14);
            transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), background 0.18s ease, box-shadow 0.18s ease;
        }
        .ad-learn-btn:hover {
            background: #f4f4f5;
            transform: translateY(-1px) scale(1.02);
            box-shadow: 0 16px 36px rgba(229, 9, 20, 0.3);
        }
        .ad-learn-btn:focus-visible {
            outline: 2px solid #ffffff;
            outline-offset: 3px;
        }
        .ad-learn-btn i {
            color: #e50914;
            font-size: 13px;
        }
        .ad-skip-btn {
            display: none;
            align-items: center;
            justify-content: center;
            gap: 9px;
            min-height: 44px;
            padding: 0 22px;
            border-radius: 6px;
            background: rgba(15, 17, 24, 0.86);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.42);
            font-family: 'Plus Jakarta Sans', sans-serif;
            font-size: 14px;
            font-weight: 800;
            letter-spacing: -0.01em;
            white-space: nowrap;
            cursor: pointer;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.58);
            transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1), background 0.18s ease, color 0.18s ease, border-color 0.18s ease;
        }
        .ad-skip-btn:hover {
            background: #ffffff;
            color: #09090b;
            border-color: #ffffff;
            transform: translateY(-1px) scale(1.02);
        }
        .ad-skip-btn:focus-visible {
            outline: 2px solid #ffffff;
            outline-offset: 3px;
        }

        /* Video-Style 15s Commercial Overlay (Netflix + Disney+ + PK Filmes) */
        .player-ad-overlay {
            position: absolute;
            inset: 0;
            z-index: 40;
            display: none;
            flex-direction: column;
            justify-content: space-between;
            background: #04060c;
            overflow: hidden;
            user-select: none;
            animation: pkAdFadeIn 0.35s cubic-bezier(0.16, 1, 0.3, 1);
        }
        @keyframes pkAdFadeIn {
            from { opacity: 0; }
            to { opacity: 1; }
        }
        .pk-ad-cinema-layer {
            position: absolute;
            inset: 0;
            z-index: 0;
            overflow: hidden;
            pointer-events: none;
        }
        .pk-ad-bg-img {
            position: absolute;
            inset: -4%;
            width: 108%;
            height: 108%;
            object-fit: cover;
            object-position: center;
            opacity: 0.58;
            filter: saturate(1.1) contrast(1.06);
            transform-origin: center center;
            animation: pkAdKenBurns 15s linear forwards;
        }
        @keyframes pkAdKenBurns {
            0% { transform: scale(1.0) translate3d(0%, 0%, 0); }
            50% { transform: scale(1.07) translate3d(-1.4%, -0.8%, 0); }
            100% { transform: scale(1.13) translate3d(-2.5%, -1.4%, 0); }
        }
        .pk-ad-light-sweep {
            position: absolute;
            inset: -30%;
            z-index: 1;
            pointer-events: none;
            background: radial-gradient(650px circle at 25% 35%, rgba(0, 99, 229, 0.24), transparent 62%),
                        radial-gradient(560px circle at 82% 70%, rgba(229, 9, 20, 0.2), transparent 60%);
            animation: pkAdLightFloat 15s ease-in-out infinite alternate;
        }
        @keyframes pkAdLightFloat {
            0% { transform: translate3d(-3%, 2%, 0) scale(1); }
            100% { transform: translate3d(4%, -3%, 0) scale(1.08); }
        }
        .pk-ad-scrim {
            position: absolute;
            inset: 0;
            z-index: 2;
            pointer-events: none;
            background:
                linear-gradient(90deg, rgba(4, 6, 12, 0.95) 0%, rgba(5, 8, 16, 0.84) 44%, rgba(5, 8, 16, 0.42) 100%),
                linear-gradient(to bottom, rgba(0, 0, 0, 0.72) 0%, transparent 24%, transparent 66%, rgba(0, 0, 0, 0.96) 100%);
        }
        .pk-ad-topbar {
            position: relative;
            z-index: 4;
            width: 100%;
            padding: 26px 40px 0;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
        }
        .pk-ad-brand {
            display: inline-flex;
            align-items: center;
            gap: 10px;
        }
        .pk-ad-brand-box {
            font-family: 'Antonio', 'Plus Jakarta Sans', sans-serif;
            font-weight: 700;
            font-size: 19px;
            letter-spacing: 0.8px;
            color: #ffffff;
            border: 1px solid rgba(161, 161, 170, 0.48);
            padding: 4px 10px;
            border-radius: 6px;
            text-transform: uppercase;
            line-height: 1;
        }
        .pk-ad-brand-sub {
            font-size: 12px;
            font-weight: 700;
            letter-spacing: 0.14em;
            text-transform: uppercase;
            color: #93c5fd;
        }
        .pk-ad-countdown {
            font-size: 13px;
            font-weight: 600;
            color: rgba(244, 244, 245, 0.88);
            font-variant-numeric: tabular-nums;
            text-align: right;
            white-space: nowrap;
        }
        .pk-ad-countdown strong {
            color: #ffffff;
            font-weight: 800;
        }

        /* 16:9 Commercial Stage Grid */
        .pk-ad-stage {
            position: relative;
            z-index: 4;
            flex: 1 1 auto;
            display: grid;
            grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
            align-items: center;
            gap: clamp(24px, 4vw, 56px);
            padding: 16px 40px 108px;
            width: 100%;
            max-width: 1440px;
            margin: 0 auto;
        }
        .pk-ad-scenes {
            position: relative;
            min-height: 250px;
            display: flex;
            align-items: center;
        }
        .pk-ad-scene {
            position: absolute;
            inset: 0;
            display: flex;
            flex-direction: column;
            justify-content: center;
            gap: 14px;
            opacity: 0;
            transform: translateY(14px);
            pointer-events: none;
            transition: opacity 0.48s cubic-bezier(0.16, 1, 0.3, 1), transform 0.48s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .player-ad-overlay[data-ad-scene="1"] .pk-ad-scene-1,
        .player-ad-overlay[data-ad-scene="2"] .pk-ad-scene-2,
        .player-ad-overlay[data-ad-scene="3"] .pk-ad-scene-3 {
            position: relative;
            opacity: 1;
            transform: translateY(0);
            pointer-events: auto;
        }
        .pk-ad-eyebrow {
            display: inline-flex;
            align-items: center;
            gap: 9px;
            font-size: 11.5px;
            font-weight: 700;
            letter-spacing: 0.14em;
            text-transform: uppercase;
            color: #93c5fd;
        }
        .pk-ad-eyebrow-bar {
            width: 18px;
            height: 2px;
            background: #e50914;
            display: block;
            flex-shrink: 0;
        }
        .pk-ad-title {
            font-size: clamp(24px, 3.1vw, 42px);
            font-weight: 800;
            line-height: 1.13;
            letter-spacing: -0.025em;
            color: #ffffff;
            text-wrap: balance;
            text-shadow: 0 4px 26px rgba(0, 0, 0, 0.72);
        }
        .pk-ad-desc {
            font-size: clamp(14px, 1.25vw, 16.5px);
            color: #d4d4d8;
            line-height: 1.55;
            max-width: 580px;
        }
        .pk-ad-specs {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, max-content));
            gap: 12px 26px;
            list-style: none;
            padding: 4px 0 0;
        }
        .pk-ad-specs li {
            display: inline-flex;
            align-items: center;
            gap: 9px;
            font-size: 14px;
            font-weight: 600;
            color: #f4f4f5;
        }
        .pk-ad-specs i {
            color: #60a5fa;
            font-size: 13px;
        }
        .pk-ad-offer {
            display: flex;
            flex-wrap: wrap;
            align-items: baseline;
            gap: 8px 14px;
            padding-top: 4px;
            font-variant-numeric: tabular-nums;
        }
        .pk-ad-price-old {
            font-size: 16px;
            color: #a1a1aa;
            text-decoration: line-through;
        }
        .pk-ad-price-now {
            font-size: clamp(28px, 3vw, 40px);
            font-weight: 800;
            color: #ffffff;
            letter-spacing: -0.025em;
        }
        .pk-ad-sep {
            color: #71717a;
        }
        .pk-ad-offer-note {
            font-size: 14px;
            font-weight: 600;
            color: #93c5fd;
        }
        .pk-ad-cta-cue {
            font-size: 13px;
            font-weight: 600;
            color: #d4d4d8;
            display: inline-flex;
            align-items: center;
            gap: 8px;
        }
        .pk-ad-cta-cue i {
            color: #e50914;
        }

        /* Right Commercial Visual Reel Showcase */
        .pk-ad-reel {
            position: relative;
            width: 100%;
            max-width: 520px;
            justify-self: end;
            aspect-ratio: 16 / 10;
            border-radius: 12px;
            overflow: hidden;
            border: 1px solid rgba(255, 255, 255, 0.16);
            background: #090b12;
            box-shadow: 0 30px 70px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(59, 130, 246, 0.16);
            transform: perspective(1000px) rotateY(-5deg);
            animation: pkAdReelFloat 15s ease-in-out forwards;
        }
        @keyframes pkAdReelFloat {
            0% { transform: perspective(1000px) rotateY(-6deg) translateY(8px) scale(0.97); }
            50% { transform: perspective(1000px) rotateY(-3deg) translateY(-4px) scale(1.0); }
            100% { transform: perspective(1000px) rotateY(-1deg) translateY(-8px) scale(1.02); }
        }
        .pk-ad-reel-media {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            object-fit: cover;
            animation: pkAdReelPan 15s linear forwards;
        }
        @keyframes pkAdReelPan {
            0% { transform: scale(1.04) translateX(0%); }
            100% { transform: scale(1.14) translateX(-3%); }
        }
        .pk-ad-reel-scrim {
            position: absolute;
            inset: 0;
            background: linear-gradient(180deg, rgba(6, 9, 16, 0.35) 0%, rgba(6, 9, 16, 0.18) 45%, rgba(6, 9, 16, 0.92) 100%);
        }
        .pk-ad-reel-top {
            position: relative;
            z-index: 2;
            padding: 12px 16px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 0.08em;
            text-transform: uppercase;
            color: rgba(255, 255, 255, 0.85);
        }
        .pk-ad-reel-caption {
            position: absolute;
            left: 16px;
            right: 16px;
            bottom: 16px;
            z-index: 2;
            display: flex;
            flex-direction: column;
            gap: 4px;
        }
        .pk-ad-reel-kicker {
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 0.1em;
            text-transform: uppercase;
            color: #93c5fd;
        }
        .pk-ad-reel-headline {
            font-size: 16px;
            font-weight: 800;
            color: #ffffff;
            line-height: 1.3;
        }

        @media (prefers-reduced-motion: reduce) {
            .player-ad-overlay,
            .pk-ad-bg-img,
            .pk-ad-light-sweep,
            .pk-ad-reel,
            .pk-ad-reel-media,
            .pk-pre-ad-notice {
                animation: none !important;
            }
            .pk-ad-scene {
                transition: opacity 0.2s ease !important;
                transform: none !important;
            }
        }

        /* Ad Playing State: Hide Back, Play/Pause, Seek -10/+10, Volume, Report, Episodes, PiP, Fullscreen; keep EXACT normal seekbar + Quero Aprender */
        body.ad-playing .player-top-bar,
        body.ad-playing .controls-bar,
        body.ad-playing .back-btn,
        body.ad-playing #playPauseBtn,
        body.ad-playing .volume-container,
        body.ad-playing #skipIntroBtn,
        body.ad-playing #skipNextBtn,
        body.ad-playing #continueWatchingPrompt,
        body.ad-playing #pkPlayerUnmuteBtn,
        body.ad-playing #pkPlayerBlockedOverlay,
        body.ad-playing #pkAdPreNotice {
            display: none !important;
        }
        body.ad-playing #adLearnBtn {
            display: inline-flex !important;
        }
        body.ad-playing #adSkipBtn {
            display: none !important;
        }
        body.ad-playing.ad-step-academy #adSkipBtn.visible {
            display: inline-flex !important;
        }
        body.ad-playing #playerAdOverlay,
        body.ad-playing.ad-step-academy #playerAdOverlay {
            display: flex !important;
        }
        .pk-video-ad-overlay {
            position: absolute;
            inset: 0;
            z-index: 41;
            display: none;
            flex-direction: column;
            justify-content: space-between;
            background: #000000;
            overflow: hidden;
            user-select: none;
            animation: pkAdFadeIn 0.3s cubic-bezier(0.16, 1, 0.3, 1);
        }
        .pk-video-ad-el {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            object-fit: contain;
            background: #000000;
            z-index: 0;
        }
        .pk-video-ad-top-scrim {
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            height: 140px;
            z-index: 2;
            pointer-events: none;
            background: linear-gradient(to bottom, rgba(0, 0, 0, 0.82) 0%, rgba(0, 0, 0, 0.36) 55%, transparent 100%);
        }
        .pk-video-ad-bottom-scrim {
            position: absolute;
            bottom: 0;
            left: 0;
            right: 0;
            height: 140px;
            z-index: 2;
            pointer-events: none;
            background: linear-gradient(to top, rgba(0, 0, 0, 0.9) 0%, rgba(0, 0, 0, 0.42) 55%, transparent 100%);
        }
        .pk-video-ad-unmute-btn {
            position: absolute;
            left: 40px;
            bottom: 72px;
            z-index: 6;
            display: none;
            align-items: center;
            gap: 8px;
            padding: 9px 16px;
            border-radius: 9999px;
            background: rgba(15, 17, 24, 0.86);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            border: 1px solid rgba(255, 255, 255, 0.24);
            color: #ffffff;
            font-family: inherit;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer;
            box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55);
            transition: background 0.16s ease, transform 0.16s ease;
        }
        .pk-video-ad-unmute-btn:hover {
            background: rgba(30, 34, 46, 0.95);
            transform: translateY(-1px);
        }
        @media (max-width: 768px) {
            .pk-video-ad-unmute-btn {
                left: 18px;
                bottom: 64px;
                padding: 8px 14px;
                font-size: 12px;
            }
        }
        body.ad-playing .player-overlay {
            background: none !important;
            opacity: 1 !important;
            pointer-events: none !important;
            justify-content: flex-end !important;
            z-index: 50 !important;
        }
        body.ad-playing .player-bottom-wrapper {
            pointer-events: auto !important;
            position: relative !important;
            z-index: 60 !important;
        }
        body.ad-playing .controls-row {
            display: flex !important;
            flex-wrap: wrap !important;
            justify-content: flex-start !important;
            margin-bottom: 4px !important;
        }
        body.ad-playing #timelineContainer {
            position: static !important;
            width: 100% !important;
            display: flex !important;
            align-items: center !important;
            gap: 15px !important;
            margin: 0 !important;
            pointer-events: none !important;
        }
        /* Match the exact normal player progress bar */
        body.ad-playing #timeline {
            flex-grow: 1 !important;
            height: 4px !important;
            background: rgba(255, 255, 255, 0.2) !important;
            border-radius: 2px !important;
            cursor: default !important;
            pointer-events: none !important;
        }
        body.ad-playing #timelineBuffered {
            display: none !important;
        }
        body.ad-playing #timelineProgress {
            background: #ffffff !important;
            border-radius: 2px !important;
            box-shadow: none !important;
        }
        body.ad-playing .timeline-handle {
            display: none !important;
        }
        body.ad-playing #timeDisplay {
            display: block !important;
            font-size: 13px !important;
            font-weight: 500 !important;
            color: rgba(255, 255, 255, 0.9) !important;
            font-feature-settings: "tnum" !important;
            font-variant-numeric: tabular-nums !important;
            white-space: nowrap !important;
        }

        @media (min-width: 1920px) {
            .pk-ad-topbar { padding: 36px 56px 0; }
            .pk-ad-stage { padding: 24px 56px 128px; max-width: 1640px; }
            .pk-ad-title { font-size: 46px; }
            .pk-ad-desc { font-size: 18px; }
            .pk-ad-specs li { font-size: 16px; }
            .pk-ad-reel { max-width: 600px; }
            .ad-learn-btn, .ad-skip-btn { min-height: 50px; padding: 0 30px; font-size: 15px; }
        }
        @media (max-width: 960px) {
            .pk-ad-stage {
                grid-template-columns: 1fr;
                align-content: end;
                gap: 18px;
                padding: 12px 24px 110px;
            }
            .pk-ad-reel {
                display: none;
            }
            .pk-ad-scenes {
                min-height: 190px;
            }
        }
        @media (max-width: 768px) {
            .pk-ad-topbar { padding: 16px 18px 0; }
            .pk-ad-brand-box { font-size: 15px; padding: 3px 8px; }
            .pk-ad-brand-sub { font-size: 10.5px; }
            .pk-ad-countdown { font-size: 11.5px; }
            .pk-ad-scrim {
                background: linear-gradient(180deg, rgba(4, 6, 12, 0.85) 0%, rgba(4, 6, 12, 0.88) 58%, rgba(0, 0, 0, 0.98) 100%);
            }
            .pk-ad-stage { padding: 12px 18px 102px; }
            .pk-ad-title { font-size: clamp(20px, 5.4vw, 27px); }
            .pk-ad-desc { font-size: 13px; line-height: 1.45; }
            .pk-ad-specs {
                grid-template-columns: 1fr;
                gap: 8px;
            }
            .pk-ad-specs li { font-size: 12.5px; }
            .pk-ad-price-now { font-size: 26px; }
            .ad-learn-btn, .ad-skip-btn { min-height: 44px; padding: 0 20px; font-size: 13.5px; }
        }
        @media (max-height: 500px) {
            .pk-ad-topbar { padding: 12px 24px 0; }
            .pk-ad-stage { padding: 8px 24px 86px; }
            .pk-ad-reel { display: none; }
            .pk-ad-scenes { min-height: 140px; }
            .pk-ad-desc { display: none; }
            .pk-ad-title { font-size: 20px; }
            .pk-ad-specs li { font-size: 11.5px; }
        }`;

  const preAdNoticeHtml = `<!-- TOP-LEFT 5s PRE-AD COUNTDOWN NOTICE -->
            <div id="pkAdPreNotice" class="pk-pre-ad-notice" role="status" aria-live="polite">
                <span class="pk-pre-ad-text">Anúncio será exibido</span>
                <span class="pk-pre-ad-timer">
                    <span class="pk-pre-ad-secs" id="pkAdPreSeconds">5s</span>
                    <svg class="pk-pre-ad-ring" viewBox="0 0 28 28" aria-hidden="true">
                        <circle class="pk-pre-ad-ring-bg" cx="14" cy="14" r="11"></circle>
                        <circle class="pk-pre-ad-ring-fg" id="pkAdPreCountdownCircle" cx="14" cy="14" r="11"></circle>
                    </svg>
                </span>
            </div>`;

  const adOverlayHtml = `<!-- PK ACADEMY VIDEO COMMERCIAL OVERLAY -->
            <div id="playerAdOverlay" class="pk-video-ad-overlay" role="dialog" aria-label="Anúncio PK Academy">
                <video id="pkAcademyAdVideo" class="pk-video-ad-el" playsinline webkit-playsinline x5-playsinline preload="auto" referrerpolicy="no-referrer"></video>
                <div class="pk-video-ad-top-scrim" aria-hidden="true"></div>
                <div class="pk-video-ad-bottom-scrim" aria-hidden="true"></div>
                <div class="pk-ad-topbar">
                    <div class="pk-ad-brand">
                        <span class="pk-ad-brand-box">PK FILMES</span>
                        <span class="pk-ad-brand-sub">Anúncio · PK Academy</span>
                    </div>
                    <div class="pk-ad-countdown" id="pkAdCountdownText">O vídeo continua em <strong>34s</strong></div>
                </div>
                <button type="button" id="pkAcademyAdUnmuteBtn" class="pk-video-ad-unmute-btn">
                    <i class="fas fa-volume-mute" aria-hidden="true"></i>
                    <span>Ativar som</span>
                </button>
            </div>`;

  const adLearnBtnHtml = `<a href="curso.html?src=player_ad" class="ad-learn-btn" id="adLearnBtn">
                            <span>Quero Aprender</span>
                            <i class="fas fa-arrow-right" aria-hidden="true"></i>
                        </a>
                        <button type="button" class="ad-skip-btn" id="adSkipBtn">
                            <span>Pular anúncio</span>
                            <i class="fas fa-forward-step" aria-hidden="true"></i>
                        </button>`;

  const episodesGalleryHtml = `<div class="episodes-gallery-wrap" id="episodesGalleryWrap">
                                <button type="button" class="control-icon episodes-gallery-btn" id="episodesGalleryBtn" title="Episódios" aria-label="Episódios da temporada" aria-expanded="false">
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <rect x="4" y="8" width="14" height="11" rx="2"></rect>
                                        <path d="M8 5h11a2 2 0 0 1 2 2v9"></path>
                                        <polygon points="10 11.5 14 13.5 10 15.5 10 11.5" fill="currentColor" stroke="none"></polygon>
                                    </svg>
                                </button>
                                <div class="episodes-gallery-panel" id="episodesGalleryPanel" role="dialog" aria-label="Episódios da temporada">
                                    <div class="episodes-gallery-header">
                                        <div class="episodes-gallery-title-row">
                                            <span class="episodes-gallery-series" id="episodesGallerySeriesTitle">Série</span>
                                            <span class="episodes-gallery-season-label" id="episodesGallerySeasonLabel">Temporada 1</span>
                                        </div>
                                        <div class="episodes-gallery-seasons" id="episodesGallerySeasons"></div>
                                    </div>
                                    <div class="episodes-gallery-list" id="episodesGalleryList"></div>
                                </div>
                            </div>`;

  return {
    name: 'pk-player-netflix-ad',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'player.html' || html.includes('src="/playerAcademyAd.js"')) {
          return html;
        }

        let out = html;

        // 1. Add Antonio + Plus Jakarta Sans fonts
        out = out.replace(
          'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap',
          'https://fonts.googleapis.com/css2?family=Antonio:wght@700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap'
        );

        // 2. Inject Netflix full-viewport fixed layout, pre-ad notice, episode gallery & PK Academy Ad CSS
        out = out.replace(
          '        @media (max-width: 600px) {',
          `${playerFixedAndAdCss}\n        @media (max-width: 600px) {`
        );

        // 3. Replace placeholder removed ad overlay with single PK Academy commercial overlay
        out = out.replace(
          /<!-- AD OVERLAY REMOVED[\s\S]*?<div id="playerAdOverlay"[^>]*><\/div>/,
          `${adOverlayHtml}`
        );

        // 4. Inject Top-Left Pre-Ad Countdown Notice directly inside #playerViewport (outside #playerOverlay)
        out = out.replace(
          '<!-- CONTROLS OVERLAY -->',
          `${preAdNoticeHtml}\n\n            <!-- CONTROLS OVERLAY -->`
        );

        // 5. Add "Quero Aprender" button inside .controls-row in place of Pular Abertura during ad
        out = out.replace(
          /(<button class="skip-intro-btn" id="skipNextBtn"[\s\S]*?<\/button>)/,
          `$1\n                        ${adLearnBtnHtml}`
        );

        // 6. Add Netflix-style Season Episodes Hover Gallery icon + drawer right beside Picture-in-Picture
        out = out.replace(
          '<button class="control-icon" onclick="togglePip()"',
          `${episodesGalleryHtml}\n                            <button class="control-icon" onclick="togglePip()"`
        );

        // 7. Remove episodes & recommendations section + footer below player
        out = out.replace(
          /<!-- EPISODES & RECOMMENDATIONS SECTION -->[\s\S]*?<\/footer>/,
          ''
        );

        // 8. Guard episodesSection / seasonSelectorContainer DOM accesses in loadChannel/loadMovie
        out = out.replace(
          "document.getElementById('episodesSection').style.display = 'block';",
          "if (document.getElementById('episodesSection')) document.getElementById('episodesSection').style.display = 'block';"
        );
        out = out.replace(
          "document.getElementById('episodesTitle').textContent = 'Outros Canais';",
          "if (document.getElementById('episodesTitle')) document.getElementById('episodesTitle').textContent = 'Outros Canais';"
        );
        out = out.replace(
          "document.getElementById('seasonSelectorContainer').style.display = 'block';",
          "if (document.getElementById('seasonSelectorContainer')) document.getElementById('seasonSelectorContainer').style.display = 'block';"
        );
        out = out.replace(
          "document.getElementById('seasonSelectorContainer').style.display = 'none';",
          "if (document.getElementById('seasonSelectorContainer')) document.getElementById('seasonSelectorContainer').style.display = 'none';"
        );
        out = out.replace(
          'function renderEpisodes() {',
          'function renderEpisodes() {\n            if (!document.getElementById("episodesGrid")) return;'
        );
        out = out.replace(
          'function renderMovieShuffle() {',
          'function renderMovieShuffle() {\n            if (!document.getElementById("episodesGrid")) return;'
        );
        out = out.replace(
          'function renderChannelRecommendations() {',
          'function renderChannelRecommendations() {\n            if (!document.getElementById("episodesGrid")) return;'
        );
        out = out.replace(
          `        function toggleSeasonDropdown() {
            const d = document.getElementById('seasonDropdown');
            d.style.display = d.style.display === 'block' ? 'none' : 'block';
        }`,
          `        function toggleSeasonDropdown() {
            const d = document.getElementById('seasonDropdown');
            if (!d) return;
            d.style.display = d.style.display === 'block' ? 'none' : 'block';
        }`
        );
        out = out.replace(
          `        window.onclick = (e) => {
            if (!e.target.matches('.season-btn') && !e.target.matches('.season-btn span') && !e.target.matches('.season-btn i')) {
                document.getElementById('seasonDropdown').style.display = 'none';
            }
        };`,
          `        window.onclick = (e) => {
            if (!e || !e.target || !e.target.matches) return;
            if (!e.target.matches('.season-btn') && !e.target.matches('.season-btn span') && !e.target.matches('.season-btn i')) {
                const sd = document.getElementById('seasonDropdown');
                if (sd) sd.style.display = 'none';
            }
        };`
        );

        // 9. Wire window.__pkAdPlaying + window.__pkEpisodesOpen checks into controls auto-hide and inline handlers
        out = out.replace(/if \(adPlaying\) return;/g, 'if (adPlaying || window.__pkAdPlaying) return;');
        out = out.replace(
          "            controlsTimeout = setTimeout(() => {\n                overlay.classList.add('controls-hidden');\n            }, 3000);",
          "            if (window.__pkAdPlaying || window.__pkEpisodesOpen) return;\n            controlsTimeout = setTimeout(() => {\n                if (!window.__pkAdPlaying && !window.__pkEpisodesOpen) overlay.classList.add('controls-hidden');\n            }, 3000);"
        );

        // 10. Expose allMovies, currentMovie, selectedSeason & notify playerAcademyAd on channel/movie load
        out = out.replace(
          'allMovies = Array.from(movieMap.values());',
          'allMovies = Array.from(movieMap.values());\n                window.__pkPlayerMovies = allMovies;'
        );
        out = out.replace(
          'function loadChannel(id) {\n            clearInterval(iframeWatchInterval);',
          'function loadChannel(id) {\n            window.__pkPendingMediaLoad = { isLive: true, id, movie: null, movies: allMovies, season: 1 };\n            if (window.__pkOnMediaLoad) window.__pkOnMediaLoad(window.__pkPendingMediaLoad);\n            clearInterval(iframeWatchInterval);'
        );
        out = out.replace(
          "                selectedSeason = sMatch ? parseInt(sMatch[1]) : 1;",
          "                selectedSeason = sMatch ? parseInt(sMatch[1]) : 1;\n                window.__pkPendingMediaLoad = { isLive: false, id: currentMovie.id, movie: currentMovie, movies: allMovies, season: selectedSeason };\n                if (window.__pkOnMediaLoad) window.__pkOnMediaLoad(window.__pkPendingMediaLoad);"
        );
        out = out.replace(
          "            } else {\n                if (document.getElementById('seasonSelectorContainer')) document.getElementById('seasonSelectorContainer').style.display = 'none';",
          "            } else {\n                window.__pkPendingMediaLoad = { isLive: Boolean(isLive), id: currentMovie.id, movie: currentMovie, movies: allMovies, season: 1 };\n                if (window.__pkOnMediaLoad) window.__pkOnMediaLoad(window.__pkPendingMediaLoad);\n                if (document.getElementById('seasonSelectorContainer')) document.getElementById('seasonSelectorContainer').style.display = 'none';"
        );

        // 11. Load playerAcademyAd.js module
        out = out.replace(
          '</body>',
          `    <script type="module" src="/playerAcademyAd.js"></script>\n</body>`
        );

        return out;
      },
    },
  };
}
