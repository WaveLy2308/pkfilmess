import path from 'path';

export function pkCourseBannerPlugin() {
  const courseCss = `
        /* ==================== BANNER DO CURSO (NETFLIX + DISNEY+ MINIMAL) ==================== */
        .pk-course-section {
            padding: 8px 3.5% 24px;
            width: 100%;
            position: relative;
        }
        .pk-course-banner {
            position: relative;
            width: 100%;
            min-height: 172px;
            border-radius: 14px;
            overflow: hidden;
            background: linear-gradient(110deg, #090b12 0%, #0e1320 55%, #160a12 100%);
            border: 1px solid rgba(255, 255, 255, 0.1);
            box-shadow: 0 20px 48px rgba(0, 0, 0, 0.58);
            display: flex;
            align-items: center;
            transition: border-color 0.22s ease, transform 0.22s ease;
        }
        .pk-course-banner:hover {
            border-color: rgba(255, 255, 255, 0.2);
        }
        .pk-course-banner::before {
            content: '';
            position: absolute;
            inset: 0;
            pointer-events: none;
            z-index: 2;
            background:
                radial-gradient(620px circle at 92% 18%, rgba(0, 99, 229, 0.18), transparent 60%),
                radial-gradient(520px circle at 10% 90%, rgba(229, 9, 20, 0.14), transparent 58%);
        }
        .pk-course-bg-img {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            object-fit: cover;
            object-position: right center;
            opacity: 0.72;
            pointer-events: none;
            z-index: 0;
        }
        .pk-course-scrim {
            position: absolute;
            inset: 0;
            z-index: 1;
            pointer-events: none;
            background: linear-gradient(
                90deg,
                #080a10 0%,
                rgba(8, 10, 16, 0.95) 44%,
                rgba(8, 10, 16, 0.72) 72%,
                rgba(8, 10, 16, 0.36) 100%
            );
        }
        .pk-course-inner {
            position: relative;
            z-index: 3;
            width: 100%;
            padding: 26px 32px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 28px;
        }
        .pk-course-copy {
            flex: 1;
            min-width: 0;
            max-width: 780px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .pk-course-eyebrow {
            display: inline-flex;
            align-items: center;
            gap: 8px;
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 0.14em;
            text-transform: uppercase;
            color: #93c5fd;
        }
        .pk-course-eyebrow-bar {
            width: 16px;
            height: 2px;
            background: #e50914;
            border-radius: 1px;
            flex-shrink: 0;
        }
        .pk-course-title {
            font-size: clamp(19px, 2vw, 27px);
            font-weight: 800;
            line-height: 1.2;
            letter-spacing: -0.02em;
            color: #ffffff;
            text-wrap: balance;
            margin: 0;
        }
        .pk-course-highlights {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px 20px;
            list-style: none;
            margin: 2px 0 0;
            padding: 0;
        }
        .pk-course-highlight-item {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            font-size: 13px;
            font-weight: 500;
            color: #d4d4d8;
            line-height: 1.35;
        }
        .pk-course-highlight-item i {
            font-size: 11px;
            color: #38bdf8;
            flex-shrink: 0;
        }
        .pk-course-actions {
            display: flex;
            flex-direction: column;
            align-items: flex-end;
            gap: 8px;
            flex-shrink: 0;
        }
        .pk-course-cta-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 10px;
            min-height: 46px;
            padding: 0 26px;
            border-radius: 8px;
            background: #e50914;
            border: 1px solid rgba(255, 255, 255, 0.14);
            color: #ffffff;
            font-size: 14px;
            font-weight: 700;
            letter-spacing: 0.01em;
            text-decoration: none;
            white-space: nowrap;
            flex-shrink: 0;
            box-shadow: 0 10px 26px rgba(229, 9, 20, 0.34);
            transition: background 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
        }
        .pk-course-cta-btn:hover {
            background: #f6121d;
            transform: translateY(-1px);
            box-shadow: 0 14px 32px rgba(229, 9, 20, 0.48);
        }
        .pk-course-cta-btn:focus-visible {
            outline: 2px solid #ffffff;
            outline-offset: 3px;
        }
        .pk-course-note {
            font-size: 11.5px;
            font-weight: 500;
            color: #a1a1aa;
            white-space: nowrap;
        }
        @media (min-width: 1920px) {
            .pk-course-section { padding: 12px 3.5% 30px; }
            .pk-course-banner { min-height: 204px; border-radius: 16px; }
            .pk-course-inner { padding: 34px 44px; gap: 40px; }
            .pk-course-title { font-size: 32px; }
            .pk-course-eyebrow { font-size: 12.5px; }
            .pk-course-highlight-item { font-size: 15.5px; gap: 9px; }
            .pk-course-cta-btn { min-height: 56px; padding: 0 34px; font-size: 16px; border-radius: 10px; }
            .pk-course-note { font-size: 13px; }
        }
        @media (max-width: 960px) {
            .pk-course-inner {
                flex-direction: column;
                align-items: flex-start;
                padding: 22px 22px;
                gap: 18px;
            }
            .pk-course-actions {
                align-items: flex-start;
                width: 100%;
            }
        }
        @media (max-width: 768px) {
            .pk-course-section { padding: 6px 14px 18px; }
            .pk-course-banner { min-height: 0; border-radius: 12px; }
            .pk-course-scrim {
                background: linear-gradient(
                    180deg,
                    rgba(8, 10, 16, 0.88) 0%,
                    rgba(8, 10, 16, 0.94) 65%,
                    rgba(8, 10, 16, 0.98) 100%
                );
            }
            .pk-course-bg-img { opacity: 0.42; object-position: center; }
            .pk-course-inner { padding: 18px 16px; gap: 14px; }
            .pk-course-eyebrow { font-size: 10px; }
            .pk-course-title { font-size: 18px; line-height: 1.25; }
            .pk-course-highlights { gap: 6px 14px; }
            .pk-course-highlight-item { font-size: 12px; }
            .pk-course-cta-btn {
                width: 100%;
                min-height: 46px;
                font-size: 14px;
            }
            .pk-course-note { font-size: 11px; }
        }
        html.pk-low-end .pk-course-banner,
        html.pk-low-end .pk-course-cta-btn {
            box-shadow: none !important;
            transition: none !important;
        }`;

  const courseSectionHtml = `
        <!-- BANNER DO CURSO (ABAIXO DE ENCONTRE AMIGOS) -->
        <section class="pk-course-section" id="coursePromoSection" aria-label="Curso Crie um site igual este">
            <div class="pk-course-banner">
                <img
                    src="/assets/course_cinema_banner.jpg"
                    alt=""
                    aria-hidden="true"
                    class="pk-course-bg-img"
                    loading="lazy"
                    referrerpolicy="no-referrer"
                >
                <div class="pk-course-scrim" aria-hidden="true"></div>
                <div class="pk-course-inner">
                    <div class="pk-course-copy">
                        <span class="pk-course-eyebrow">
                            <span class="pk-course-eyebrow-bar" aria-hidden="true"></span>
                            PK Academy · Curso Completo
                        </span>
                        <h2 class="pk-course-title">Crie um site igual este, só com um celular ou pc com IA grátis</h2>
                        <ul class="pk-course-highlights">
                            <li class="pk-course-highlight-item"><i class="fas fa-headset" aria-hidden="true"></i><span>Suporte 24 horas</span></li>
                            <li class="pk-course-highlight-item"><i class="fas fa-shield-alt" aria-hidden="true"></i><span>7 dias para pedir reembolso</span></li>
                            <li class="pk-course-highlight-item"><i class="fas fa-film" aria-hidden="true"></i><span>Banco de dados com + de 1000 filmes e séries</span></li>
                            <li class="pk-course-highlight-item"><i class="fas fa-users" aria-hidden="true"></i><span>Watch party e muito mais</span></li>
                        </ul>
                    </div>
                    <div class="pk-course-actions">
                        <a href="curso.html" id="pkCourseBannerCta" class="pk-course-cta-btn">
                            <span>Quero Aprender</span>
                            <i class="fas fa-arrow-right" aria-hidden="true"></i>
                        </a>
                        <span class="pk-course-note">Celular ou PC · Acesso imediato</span>
                    </div>
                </div>
            </div>
        </section>`;

  return {
    name: 'pk-course-banner-home',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'index.html' || html.includes('id="coursePromoSection"')) return html;

        let out = html.replace('</style>\n</head>', `${courseCss}\n    </style>\n</head>`);
        if (out === html) {
          out = html.replace('</head>', `<style>${courseCss}</style>\n</head>`);
        }

        out = out.replace(
          '<!-- SEÇÕES PRINCIPAIS E CARROSSÉIS (Preserved 100%) -->',
          `${courseSectionHtml}\n\n        <!-- SEÇÕES PRINCIPAIS E CARROSSÉIS (Preserved 100%) -->`
        );

        out = out.replace('</body>', `    <script type="module" src="/courseBannerSection.js"></script>\n</body>`);
        return out;
      },
    },
  };
}
