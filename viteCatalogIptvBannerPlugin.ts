import path from 'path';

export function pkCatalogIptvBannerPlugin() {
  const bannerCss = `
        /* ==================== BANNER PKIPTV + VIP (CATÁLOGO COMPLETO) ==================== */
        .pk-iptv-banner-section {
            padding: 2px 3.5% 14px;
            width: 100%;
            position: relative;
        }
        .pk-iptv-banner-card {
            position: relative;
            width: 100%;
            border-radius: 14px;
            overflow: hidden;
            background: linear-gradient(122deg, #101219 0%, #151116 58%, #1a1114 100%);
            border: 1px solid rgba(255, 255, 255, 0.1);
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.48);
            transition: border-color 0.2s ease, box-shadow 0.2s ease;
        }
        .pk-iptv-banner-card::before {
            content: '';
            position: absolute;
            inset: 0;
            pointer-events: none;
            background:
                radial-gradient(460px circle at 94% 12%, rgba(245, 181, 10, 0.14), transparent 62%),
                radial-gradient(420px circle at 6% 92%, rgba(229, 9, 20, 0.14), transparent 60%);
        }
        .pk-iptv-banner-card:hover {
            border-color: rgba(245, 181, 10, 0.34);
        }
        .pk-iptv-banner-inner {
            position: relative;
            z-index: 1;
            padding: 15px 20px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 18px 24px;
        }
        .pk-iptv-banner-copy {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 5px;
        }
        .pk-iptv-kicker {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            font-size: 10.5px;
            font-weight: 800;
            letter-spacing: 0.13em;
            text-transform: uppercase;
            color: #fbbf24;
        }
        .pk-iptv-kicker-line {
            width: 14px;
            height: 2px;
            border-radius: 1px;
            background: #e50914;
            flex-shrink: 0;
        }
        .pk-iptv-banner-title {
            margin: 0;
            font-size: clamp(15px, 1.45vw, 18.5px);
            font-weight: 800;
            line-height: 1.25;
            letter-spacing: -0.015em;
            color: #ffffff;
            text-wrap: balance;
        }
        .pk-iptv-banner-desc {
            margin: 0;
            font-size: 12.5px;
            line-height: 1.48;
            color: #d4d4d8;
            max-width: 78ch;
        }
        .pk-iptv-banner-desc strong {
            color: #ffffff;
            font-weight: 700;
        }
        .pk-iptv-banner-actions {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-shrink: 0;
        }
        .pk-iptv-cta-primary {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            min-height: 40px;
            padding: 0 18px;
            border-radius: 9px;
            background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%);
            color: #09090b;
            font-size: 12.5px;
            font-weight: 800;
            letter-spacing: 0.01em;
            text-decoration: none;
            white-space: nowrap;
            flex-shrink: 0;
            box-shadow: 0 6px 18px rgba(245, 181, 10, 0.24);
            transition: transform 0.16s ease, filter 0.16s ease, box-shadow 0.16s ease;
        }
        .pk-iptv-cta-primary:hover {
            transform: translateY(-1px);
            filter: brightness(1.06);
            box-shadow: 0 10px 24px rgba(245, 181, 10, 0.34);
        }
        .pk-iptv-cta-secondary {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            min-height: 40px;
            padding: 0 14px;
            border-radius: 9px;
            background: rgba(255, 255, 255, 0.06);
            border: 1px solid rgba(255, 255, 255, 0.14);
            color: #f4f4f5;
            font-size: 12.5px;
            font-weight: 600;
            text-decoration: none;
            white-space: nowrap;
            flex-shrink: 0;
            transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
        }
        .pk-iptv-cta-secondary:hover {
            background: rgba(255, 255, 255, 0.12);
            border-color: rgba(255, 255, 255, 0.28);
            color: #ffffff;
        }
        .pk-iptv-cta-secondary[hidden] {
            display: none !important;
        }
        .pk-iptv-cta-primary:focus-visible,
        .pk-iptv-cta-secondary:focus-visible,
        .pk-iptv-why-btn:focus-visible,
        .pk-iptv-modal-close:focus-visible,
        .pk-iptv-modal-btn-primary:focus-visible,
        .pk-iptv-modal-btn-secondary:focus-visible {
            outline: 2px solid #ffffff;
            outline-offset: 2px;
        }
        .pk-iptv-info-row {
            margin-top: 7px;
            display: flex;
            align-items: center;
            padding-left: 2px;
        }
        .pk-iptv-why-btn {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            background: transparent;
            border: none;
            padding: 6px 8px;
            margin-left: -8px;
            min-height: 36px;
            border-radius: 8px;
            color: #a1a1aa;
            font-size: 12px;
            font-weight: 500;
            cursor: pointer;
            text-align: left;
            transition: color 0.16s ease, background 0.16s ease;
        }
        .pk-iptv-why-btn i {
            color: #fbbf24;
            font-size: 13px;
            flex-shrink: 0;
        }
        .pk-iptv-why-btn:hover {
            color: #ffffff;
            background: rgba(255, 255, 255, 0.05);
        }

        /* Modal explicativo */
        html.pk-iptv-modal-open,
        html.pk-iptv-modal-open body {
            overflow: hidden !important;
        }
        .pk-iptv-modal-overlay {
            position: fixed;
            inset: 0;
            z-index: 9999;
            background: rgba(0, 0, 0, 0.8);
            backdrop-filter: blur(8px);
            -webkit-backdrop-filter: blur(8px);
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 16px;
            opacity: 0;
            transition: opacity 0.18s ease;
        }
        .pk-iptv-modal-overlay[hidden] {
            display: none !important;
        }
        .pk-iptv-modal-overlay.is-open {
            opacity: 1;
        }
        .pk-iptv-modal-dialog {
            width: 100%;
            max-width: 460px;
            border-radius: 16px;
            background: #131318;
            border: 1px solid rgba(255, 255, 255, 0.12);
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.88);
            padding: 22px;
            position: relative;
            color: #ffffff;
        }
        .pk-iptv-modal-close {
            position: absolute;
            top: 14px;
            right: 14px;
            width: 36px;
            height: 36px;
            border-radius: 9px;
            background: rgba(255, 255, 255, 0.07);
            border: 1px solid rgba(255, 255, 255, 0.12);
            color: #d4d4d8;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            transition: background 0.16s ease, color 0.16s ease;
        }
        .pk-iptv-modal-close:hover {
            background: rgba(255, 255, 255, 0.14);
            color: #ffffff;
        }
        .pk-iptv-modal-head {
            display: flex;
            align-items: center;
            gap: 12px;
            padding-right: 40px;
            margin-bottom: 12px;
        }
        .pk-iptv-modal-icon {
            width: 38px;
            height: 38px;
            border-radius: 10px;
            background: rgba(245, 181, 10, 0.14);
            border: 1px solid rgba(245, 181, 10, 0.34);
            color: #fbbf24;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 16px;
            flex-shrink: 0;
        }
        .pk-iptv-modal-title {
            margin: 0;
            font-size: 16.5px;
            font-weight: 800;
            line-height: 1.3;
            color: #ffffff;
        }
        .pk-iptv-modal-body {
            display: flex;
            flex-direction: column;
            gap: 10px;
            font-size: 13px;
            line-height: 1.55;
            color: #d4d4d8;
            margin-bottom: 18px;
        }
        .pk-iptv-modal-body strong {
            color: #ffffff;
        }
        .pk-iptv-modal-actions {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 10px;
        }
        .pk-iptv-modal-btn-primary {
            flex: 1;
            min-width: 170px;
            min-height: 42px;
            padding: 0 16px;
            border-radius: 9px;
            background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%);
            color: #09090b;
            font-size: 13px;
            font-weight: 800;
            text-decoration: none;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            white-space: nowrap;
        }
        .pk-iptv-modal-btn-secondary {
            min-height: 42px;
            padding: 0 18px;
            border-radius: 9px;
            background: rgba(255, 255, 255, 0.07);
            border: 1px solid rgba(255, 255, 255, 0.14);
            color: #e4e4e7;
            font-size: 13px;
            font-weight: 600;
            cursor: pointer;
            white-space: nowrap;
        }
        .pk-iptv-modal-btn-secondary:hover {
            background: rgba(255, 255, 255, 0.14);
            color: #ffffff;
        }

        @media (max-width: 960px) {
            .pk-iptv-banner-inner {
                flex-direction: column;
                align-items: flex-start;
                gap: 12px;
                padding: 15px 16px;
            }
            .pk-iptv-banner-actions {
                width: 100%;
                flex-wrap: wrap;
            }
        }
        @media (max-width: 768px) {
            .pk-iptv-banner-section {
                padding: 2px 14px 12px;
            }
            .pk-iptv-banner-card {
                border-radius: 12px;
            }
            .pk-iptv-banner-inner {
                padding: 13px 14px;
            }
            .pk-iptv-banner-title {
                font-size: 14.5px;
            }
            .pk-iptv-banner-desc {
                font-size: 12px;
            }
            .pk-iptv-cta-primary,
            .pk-iptv-cta-secondary {
                flex: 1;
                min-height: 40px;
                font-size: 12px;
                padding: 0 12px;
            }
            .pk-iptv-why-btn {
                font-size: 11.5px;
            }
        }
        @media (prefers-reduced-motion: reduce) {
            .pk-iptv-banner-card,
            .pk-iptv-cta-primary,
            .pk-iptv-cta-secondary,
            .pk-iptv-why-btn,
            .pk-iptv-modal-overlay {
                transition: none !important;
            }
        }
        html.pk-low-end .pk-iptv-banner-card,
        html.pk-low-end .pk-iptv-cta-primary {
            box-shadow: none !important;
        }
        html.pk-low-end .pk-iptv-modal-overlay {
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
        }`;

  const bannerSectionHtml = `
        <!-- ANÚNCIO PKIPTV + VIP (ABAIXO DO CATÁLOGO COMPLETO) -->
        <section class="pk-iptv-banner-section" id="pkCatalogIptvBannerSection" aria-label="Plano PKIPTV e Assinatura VIP">
            <div class="pk-iptv-banner-card">
                <div class="pk-iptv-banner-inner">
                    <div class="pk-iptv-banner-copy">
                        <span class="pk-iptv-kicker">
                            <span class="pk-iptv-kicker-line" aria-hidden="true"></span>
                            PKIPTV · +50 mil filmes e séries
                        </span>
                        <h2 class="pk-iptv-banner-title" id="pkIptvBannerTitle">Desbloqueie mais 50 mil filmes e séries com o PKIPTV</h2>
                        <p class="pk-iptv-banner-desc" id="pkIptvBannerDesc">
                            Assista sem preocupações — e <strong>isso vale para o PK Party!</strong> Ou assine o <strong>VIP (R$ 9,99/mês)</strong> e obtenha tudo na palma da sua mão por um mês, liberado automaticamente sem ir em Meu Perfil.
                        </p>
                    </div>
                    <div class="pk-iptv-banner-actions">
                        <a href="/vip" id="pkIptvBannerVipCta" class="pk-iptv-cta-primary">
                            <i class="fas fa-crown" aria-hidden="true"></i>
                            <span id="pkIptvBannerVipCtaText">Assinar VIP · R$ 9,99/mês</span>
                        </a>
                        <a href="/perfil?tab=iptv" id="pkIptvBannerSetupCta" class="pk-iptv-cta-secondary">
                            <i class="fas fa-key" aria-hidden="true"></i>
                            <span>Já tenho PKIPTV</span>
                        </a>
                    </div>
                </div>
            </div>
            <div class="pk-iptv-info-row">
                <button
                    type="button"
                    id="pkIptvWhyBtn"
                    class="pk-iptv-why-btn"
                    aria-haspopup="dialog"
                    aria-controls="pkIptvWhyModal"
                >
                    <i class="fas fa-info-circle" aria-hidden="true"></i>
                    <span>Por que preciso pagar para liberar mais 50 mil conteúdo?</span>
                </button>
            </div>
        </section>`;

  const modalAndScriptHtml = `
    <!-- MODAL EXPLICATIVO PKIPTV / MANUTENÇÃO -->
    <div
        id="pkIptvWhyModal"
        class="pk-iptv-modal-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pkIptvWhyModalTitle"
        aria-hidden="true"
        hidden
    >
        <div class="pk-iptv-modal-dialog" role="document">
            <button type="button" id="pkIptvWhyCloseBtn" class="pk-iptv-modal-close" aria-label="Fechar janela">
                <i class="fas fa-times" aria-hidden="true"></i>
            </button>
            <div class="pk-iptv-modal-head">
                <div class="pk-iptv-modal-icon" aria-hidden="true">
                    <i class="fas fa-info-circle"></i>
                </div>
                <h3 id="pkIptvWhyModalTitle" class="pk-iptv-modal-title">Por que preciso pagar para liberar os +50 mil conteúdos?</h3>
            </div>
            <div class="pk-iptv-modal-body">
                <p>
                    Manter o site no ar com <strong>mais de 50 mil filmes e séries</strong> disponíveis exige servidores dedicados, alto consumo de banda de vídeo e manutenção constante.
                </p>
                <p>
                    Precisamos arrecadar esse valor para <strong>manter o site funcionando com estabilidade</strong> e continuar <strong>trazendo novas funcionalidades</strong> — como salas aprimoradas no <strong>PK Party</strong>, suporte Smart TV e melhorias contínuas.
                </p>
                <p>
                    Com o <strong>VIP por apenas R$ 9,99/mês</strong>, você ajuda o projeto a crescer e recebe automaticamente os <strong>+50 mil títulos liberados</strong> por 1 mês (sem anúncios e sem precisar configurar em Meu Perfil).
                </p>
            </div>
            <div class="pk-iptv-modal-actions">
                <a href="/vip" class="pk-iptv-modal-btn-primary">
                    <i class="fas fa-crown" aria-hidden="true"></i>
                    <span>Assinar VIP · R$ 9,99/mês</span>
                </a>
                <button type="button" id="pkIptvWhyOkBtn" class="pk-iptv-modal-btn-secondary">Entendi</button>
            </div>
        </div>
    </div>
    <script type="module" src="/catalogIptvBanner.js"></script>`;

  return {
    name: 'pk-catalog-iptv-banner',
    transformIndexHtml: {
      order: 'pre' as const,
      handler(html: string, ctx: { filename?: string; path?: string }) {
        const rawBase = path.basename(ctx?.filename || ctx?.path || '');
        const pageName = (rawBase && rawBase !== '/' ? rawBase : 'index.html').toLowerCase();
        if (pageName !== 'catalogo.html' || html.includes('id="pkCatalogIptvBannerSection"')) return html;

        let out = html.replace('</style>\n</head>', `${bannerCss}\n    </style>\n</head>`);
        if (out === html) {
          out = html.replace('</head>', `<style>${bannerCss}</style>\n</head>`);
        }

        out = out.replace(
          '<!-- INTERACTIVE FILTERS -->',
          `${bannerSectionHtml}\n\n        <!-- INTERACTIVE FILTERS -->`
        );

        out = out.replace('</body>', `${modalAndScriptHtml}\n</body>`);
        return out;
      },
    },
  };
}
