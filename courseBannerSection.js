import { supabase } from './supabaseClient.js';

function initCourseBannerSection() {
    const ctaLink = document.getElementById('pkCourseBannerCta');
    if (!ctaLink || ctaLink.dataset.pkBound === '1') return;
    ctaLink.dataset.pkBound = '1';

    ctaLink.addEventListener('click', () => {
        try {
            if (supabase && typeof supabase.rpc === 'function') {
                Promise.resolve(
                    supabase.rpc('track_course_event', {
                        p_event_type: 'click',
                        p_referrer: 'home_course_banner',
                    })
                ).catch(() => {});
            }
        } catch (_) {
            // Non-blocking analytics
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initCourseBannerSection);
} else {
    initCourseBannerSection();
}
