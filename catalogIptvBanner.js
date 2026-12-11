function getIptvState() {
    try {
        const api = window.__pkIptv;
        if (!api) return { isVip: false, hasManual: false };
        const isVip = typeof api.isVipUser === 'function' ? !!api.isVipUser() : false;
        const hasManual = typeof api.hasManualIptvConfig === 'function' ? !!api.hasManualIptvConfig() : false;
        return { isVip, hasManual };
    } catch (_) {
        return { isVip: false, hasManual: false };
    }
}

function syncBannerCopy() {
    const titleEl = document.getElementById('pkIptvBannerTitle');
    const descEl = document.getElementById('pkIptvBannerDesc');
    const vipCtaEl = document.getElementById('pkIptvBannerVipCta');
    const vipCtaTextEl = document.getElementById('pkIptvBannerVipCtaText');
    const setupCtaEl = document.getElementById('pkIptvBannerSetupCta');
    if (!titleEl || !descEl || !vipCtaEl || !vipCtaTextEl) return;

    const { isVip, hasManual } = getIptvState();
    if (isVip) {
        titleEl.textContent = 'VIP ativo · +50 mil filmes e séries já liberados';
        descEl.innerHTML =
            'Seu plano VIP desbloqueia todo o catálogo <strong>PKIPTV</strong> automaticamente (inclusive no <strong>PK Party</strong>), sem anúncios e sem precisar configurar em Meu Perfil.';
        vipCtaTextEl.textContent = 'Meu Plano VIP';
        if (setupCtaEl) setupCtaEl.hidden = true;
    } else if (hasManual) {
        titleEl.textContent = 'PKIPTV conectado · +50 mil filmes e séries liberados';
        descEl.innerHTML =
            'Seu catálogo estendido já está ativo aqui e no <strong>PK Party</strong>. Quer zerar anúncios, criar salas ilimitadas e renovar tudo junto? Assine o <strong>VIP por R$ 7,99/mês</strong>.';
        vipCtaTextEl.textContent = 'Assinar VIP · R$ 7,99/mês';
        if (setupCtaEl) {
            setupCtaEl.hidden = false;
            const span = setupCtaEl.querySelector('span');
            if (span) span.textContent = 'Gerenciar PKIPTV';
        }
    } else {
        titleEl.textContent = 'Desbloqueie mais 50 mil filmes e séries com o PKIPTV';
        descEl.innerHTML =
            'Assista sem preocupações — e <strong>isso vale para o PK Party!</strong> Ou assine o <strong>VIP (R$ 7,99/mês)</strong> e obtenha tudo na palma da sua mão por um mês, liberado automaticamente sem ir em Meu Perfil.';
        vipCtaTextEl.textContent = 'Assinar VIP · R$ 7,99/mês';
        if (setupCtaEl) {
            setupCtaEl.hidden = false;
            const span = setupCtaEl.querySelector('span');
            if (span) span.textContent = 'Já tenho PKIPTV';
        }
    }
}

function initCatalogIptvBanner() {
    const whyBtn = document.getElementById('pkIptvWhyBtn');
    const modal = document.getElementById('pkIptvWhyModal');
    const closeBtn = document.getElementById('pkIptvWhyCloseBtn');
    const okBtn = document.getElementById('pkIptvWhyOkBtn');

    syncBannerCopy();
    window.addEventListener('pk-iptv-config-changed', syncBannerCopy);

    if (!whyBtn || !modal || whyBtn.dataset.pkBound === '1') return;
    whyBtn.dataset.pkBound = '1';

    let lastFocused = null;

    function openModal(triggerEl) {
        lastFocused = triggerEl instanceof HTMLElement
            ? triggerEl
            : (document.activeElement instanceof HTMLElement ? document.activeElement : whyBtn);
        modal.hidden = false;
        modal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('pk-iptv-modal-open');
        requestAnimationFrame(() => {
            modal.classList.add('is-open');
            if (closeBtn) closeBtn.focus();
        });
    }

    function closeModal() {
        modal.classList.remove('is-open');
        modal.setAttribute('aria-hidden', 'true');
        modal.hidden = true;
        document.documentElement.classList.remove('pk-iptv-modal-open');
        if (lastFocused && typeof lastFocused.focus === 'function') {
            lastFocused.focus();
        }
    }

    window.__pkOpenIptvWhyModal = openModal;

    whyBtn.addEventListener('click', () => openModal(whyBtn));
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    if (okBtn) okBtn.addEventListener('click', closeModal);

    modal.addEventListener('click', (event) => {
        if (event.target === modal) {
            closeModal();
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !modal.hidden) {
            event.preventDefault();
            closeModal();
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCatalogIptvBanner);
} else {
    initCatalogIptvBanner();
}
