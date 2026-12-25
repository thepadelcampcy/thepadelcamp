/**
 * Padel Camp Cyprus - Main JavaScript
 * ===================================
 */

// Google Apps Script URL для отправки данных
const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyRFc1LgrjR1okUiCvZRepdiKKhM0u_BcIfJz0pfpJhnqDvkXpHCeUUQYiEVpt18CvLOA/exec';

// Anti-spam: page load timestamp, used to reject submissions that arrive
// too fast to be a human (bots that auto-fill + submit instantly)
const PAGE_LOAD_TIME = Date.now();
const MIN_SUBMIT_DELAY_MS = 3000;

// Anti-spam check for form submit handlers: honeypot field must stay empty
// (bots that auto-fill every input trip it) and submission must not be
// suspiciously instant. Returns true if the submission looks like a bot.
function isBotSubmission(form) {
    const honeypot = form.querySelector('.hp-field');
    if (honeypot && honeypot.value) return true;
    if (Date.now() - PAGE_LOAD_TIME < MIN_SUBMIT_DELAY_MS) return true;
    return false;
}

// Current page language (en / ru / el), used to pick the right text for
// modals that are shared between index.html, ru/index.html and el/index.html.
function getPageLang() {
    const lang = document.documentElement.lang;
    return (lang === 'ru' || lang === 'el') ? lang : 'en';
}

// Функция для отправки данных в Google Sheets + Telegram
function sendToGoogleSheets(data) {
    // Which ad the visitor came from (pixels.js); the script puts it in the sheet and Telegram.
    if (typeof getStoredUtm === 'function') data = Object.assign({}, data, getStoredUtm());
    return fetch(GOOGLE_SCRIPT_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(data)
    });
}

// no-cors hides the server's answer, but a dropped request (offline, in-app
// browser, blocked script.google.com) still rejects. Without this the success
// screen stays and the lead is lost silently: turn it into a WhatsApp fallback.
const SEND_FAILED_TEXT = {
    en: { heading: 'Not sent', text: 'We could not send your request. Please message us on' },
    ru: { heading: 'Не отправлено', text: 'Не удалось отправить заявку. Напишите нам в' },
    el: { heading: 'Δεν στάλθηκε', text: 'Το αίτημα δεν στάλθηκε. Στείλτε μας μήνυμα στο' }
};

function showSendFailed(modalContent) {
    const box = modalContent && modalContent.querySelector('.payment-success');
    if (!box) return; // the modal was closed or reopened meanwhile
    const T = SEND_FAILED_TEXT[getPageLang()];
    box.querySelector('.payment-success-icon').textContent = '!';
    box.querySelector('h2').textContent = T.heading;
    box.querySelector('.payment-success-subtitle').innerHTML =
        T.text + ' <a href="https://wa.me/35797497756" target="_blank" rel="noopener nofollow">WhatsApp</a>';
}

document.addEventListener('DOMContentLoaded', function() {
    // Initialize all modules
    initMobileMenu();
    initSmoothScroll();
    initProgramTabs();
    initFAQ();
    initHeaderScroll();
    initAnimations();
    initServicesCarouselDots();
    initPricingViewTracking();

    // Static Stripe links (no form in front of them) need attribution
    // applied on load, since there's no JS-generated innerHTML step to
    // hook into like the camp/massage flows.
    ['mediaPackageStripeLink', 'morningStripeLink', 'eveningStripeLink', 'weekendStripeLink', 'morningDepositLink', 'eveningDepositLink'].forEach(function(id) {
        var link = document.getElementById(id);
        if (link && typeof appendStripeAttribution === 'function') {
            link.href = appendStripeAttribution(link.href);
        }
    });
});

/**
 * Mobile Menu Toggle
 */
function initMobileMenu() {
    const mobileMenuBtn = document.getElementById('mobileMenuBtn');
    const nav = document.getElementById('nav');
    const navLinks = document.querySelectorAll('.nav-list a');

    if (mobileMenuBtn && nav) {
        mobileMenuBtn.addEventListener('click', function() {
            this.classList.toggle('active');
            nav.classList.toggle('active');
            document.body.style.overflow = nav.classList.contains('active') ? 'hidden' : '';
        });

        // Close menu when clicking a link
        navLinks.forEach(link => {
            link.addEventListener('click', function() {
                mobileMenuBtn.classList.remove('active');
                nav.classList.remove('active');
                document.body.style.overflow = '';
            });
        });

        // Close menu when clicking outside
        document.addEventListener('click', function(e) {
            if (!nav.contains(e.target) && !mobileMenuBtn.contains(e.target) && nav.classList.contains('active')) {
                mobileMenuBtn.classList.remove('active');
                nav.classList.remove('active');
                document.body.style.overflow = '';
            }
        });
    }
}

/**
 * Smooth Scrolling for Anchor Links
 */
function initSmoothScroll() {
    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', function(e) {
            e.preventDefault();
            const targetId = this.getAttribute('href');

            if (targetId === '#') return;

            const target = document.querySelector(targetId);
            if (target) {
                // scroll-margin-top (see CSS) handles the header offset —
                // reading .header's live offsetHeight here was wrong: on
                // this design the header shrinks from 25vh to 70px once
                // .scrolled kicks in, so a click from the very top used the
                // large pre-scroll height and landed short of the target.
                target.scrollIntoView({ behavior: (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth', block: 'start' });
            }
        });
    });
}

/**
 * Program Tabs (Limassol / Larnaca)
 */
function initProgramTabs() {
    const tabBtns = document.querySelectorAll('.tab-btn');
    const programContents = document.querySelectorAll('.program-content');

    tabBtns.forEach(btn => {
        btn.addEventListener('click', function() {
            const targetTab = this.dataset.tab;

            // Remove active class from all
            tabBtns.forEach(b => b.classList.remove('active'));
            programContents.forEach(c => c.classList.remove('active'));

            // Add active class to clicked
            this.classList.add('active');
            const targetContent = document.getElementById(targetTab);
            if (targetContent) {
                targetContent.classList.add('active');
            }
        });
    });

    // Program details accordion (View details)
    const detailsButtons = document.querySelectorAll('.btn-view-details');

    detailsButtons.forEach(btn => {
        btn.addEventListener('click', function() {
            const block = this.closest('.program-details-block');
            if (!block) return;

            const isActive = block.classList.contains('active');
            block.classList.toggle('active', !isActive);
            this.setAttribute('aria-expanded', String(!isActive));
            this.textContent = isActive ? this.dataset.labelView : this.dataset.labelHide;

            const grid = block.closest('.program-cards-grid');
            if (grid) {
                clearTimeout(grid._relaxTimer);
                if (!isActive) {
                    // hold the stretched heights so dropping the stretch does not shrink the neighbour
                    // shortcut: not recalculated on window resize while a card stays open
                    if (!grid.classList.contains('has-open')) {
                        Array.from(grid.children).forEach(card => { card.style.minHeight = card.offsetHeight + 'px'; });
                    }
                    grid.classList.add('has-open');
                } else if (!grid.querySelector('.program-details-block.active')) {
                    // wait for the 0.4s collapse before the cards are equalised again
                    grid._relaxTimer = setTimeout(() => {
                        grid.classList.remove('has-open');
                        Array.from(grid.children).forEach(card => { card.style.minHeight = ''; });
                    }, 450);
                }
            }
        });
    });
}

/**
 * Focus handling shared by the dialogs: focus moves to the close button when a
 * dialog opens and returns to the element that opened it when it closes.
 */
let focusBeforeDialog = null;
function focusDialog(modal) {
    focusBeforeDialog = document.activeElement;
    const target = modal.querySelector('.massage-modal-close, .video-lightbox-close');
    if (target) target.focus({ preventScroll: true });
}
function restoreDialogFocus() {
    if (focusBeforeDialog && focusBeforeDialog.focus) focusBeforeDialog.focus({ preventScroll: true });
    focusBeforeDialog = null;
}

/**
 * Service Booking Form Modal
 */
function openServiceBookingForm(serviceName, price) {
    const modal = document.getElementById('serviceBookingModal');
    const titleEl = document.getElementById('serviceBookingTitle');
    const infoEl = document.getElementById('selectedServiceInfo');
    const serviceNameInput = document.getElementById('serviceName');
    const priceInput = document.getElementById('servicePrice');

    if (modal && infoEl && serviceNameInput && priceInput) {
        // Update the displayed info
        const lang = getPageLang();
        const titleText = { en: 'Book Service', ru: 'Забронировать услугу', el: 'Κράτηση Υπηρεσίας' };
        const hourText = { en: 'hour', ru: 'час', el: 'ώρα' };

        if (titleEl) {
            titleEl.textContent = titleText[lang];
        }

        const priceText = serviceName.includes('hour') || serviceName.includes('час') || serviceName.includes('ώρα')
            ? `€${price} / ${hourText[lang]}`
            : `€${price}`;

        infoEl.textContent = `${serviceName} — ${priceText}`;

        // Set hidden form values
        serviceNameInput.value = serviceName;
        priceInput.value = price;

        // Open booking form modal
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
        focusDialog(modal);
    }
}

function closeServiceBookingModal() {
    const modal = document.getElementById('serviceBookingModal');
    if (modal) {
        modal.classList.remove('active');
        document.body.style.overflow = '';
        restoreDialogFocus();

        // Reset form
        const form = document.getElementById('serviceBookingForm');
        if (form) {
            form.reset();
        }
    }
}

/**
 * Lead Capture ("Get details first") Modal
 * For visitors not ready to pay yet: name + WhatsApp/phone go to the forms
 * Apps Script as a type 'service' row (Service Bookings sheet + Telegram),
 * so no backend change was needed.
 */
let leadModalTemplate = null;

function openLeadForm(campSlug, campName) {
    const modal = document.getElementById('leadModal');
    if (!modal) return;
    const content = modal.querySelector('.massage-booking-modal-content');
    // The success screen replaces the form; restore it on every open
    if (leadModalTemplate === null) {
        leadModalTemplate = content.innerHTML;
    } else {
        content.innerHTML = leadModalTemplate;
    }
    document.getElementById('leadCampInfo').textContent = campName;
    document.getElementById('leadCamp').value = campSlug;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
    focusDialog(modal);
}

// Shareable link that opens the lead form on load: /#notify (no camp) or
// /#notify-morning, /#notify-evening, /#notify-weekend (that camp's button).
document.addEventListener('DOMContentLoaded', function() {
    const m = location.hash.match(/^#notify(?:-(morning|evening|weekend))?$/);
    if (!m) return;
    const btn = m[1] && document.querySelector('.schedule-lead[onclick*="' + m[1] + '_camp"]');
    if (btn) btn.click();
    else openLeadForm('', '');
});

// Ad links /#camp-morning|evening|weekend|5day: on a phone the card is taller than
// the screen, so the browser's own jump hides its Book button. If the whole
// card fits, put it just under the header; otherwise scroll until Book is
// visible at the bottom of the screen.
window.addEventListener('load', function() {
    // Morning and Evening are now one card (#camp-5day); old ad links still land on it.
    const m = location.hash.match(/^#camp-(morning|evening|weekend|5day)$/);
    const card = m && (document.getElementById('camp-' + m[1]) || ((m[1] === 'morning' || m[1] === 'evening') && document.getElementById('camp-5day')));
    const cta = card && card.querySelector('.schedule-cta');
    if (!cta) return;
    // Header height is still animating at load; the CSS scroll-margin
    // (scrolled header + gap) is the stable offset.
    const gap = 12;
    const top = card.getBoundingClientRect().top + window.pageYOffset - parseFloat(getComputedStyle(card).scrollMarginTop);
    const ctaBottom = cta.getBoundingClientRect().bottom + window.pageYOffset;
    window.scrollTo(0, Math.max(top, ctaBottom + gap * 2 - window.innerHeight));
});

function closeLeadModal() {
    const modal = document.getElementById('leadModal');
    if (modal && modal.classList.contains('active')) {
        modal.classList.remove('active');
        document.body.style.overflow = '';
        restoreDialogFocus();
    }
}

/**
 * FAQ Accordion
 */
function initFAQ() {
    const faqItems = document.querySelectorAll('.faq-item');

    faqItems.forEach(item => {
        const question = item.querySelector('.faq-question');

        question.addEventListener('click', function() {
            const isActive = item.classList.contains('active');

            // Close all FAQ items
            faqItems.forEach(i => i.classList.remove('active'));

            // Open clicked item if it wasn't active
            if (!isActive) {
                item.classList.add('active');
            }
            faqItems.forEach(i => i.querySelector('.faq-question').setAttribute('aria-expanded', String(i.classList.contains('active'))));
        });
    });

    // Approach Accordion (Goals/Methodology)
    const approachItems = document.querySelectorAll('.approach-item');

    approachItems.forEach(item => {
        const question = item.querySelector('.approach-question');

        question.addEventListener('click', function() {
            const isActive = item.classList.contains('active');

            // Close all approach items
            approachItems.forEach(i => i.classList.remove('active'));

            // Open clicked item if it wasn't active
            if (!isActive) {
                item.classList.add('active');
            }
            approachItems.forEach(i => i.querySelector('.approach-question').setAttribute('aria-expanded', String(i.classList.contains('active'))));
        });
    });
}

/**
 * Header Scroll Effect
 */
function initHeaderScroll() {
    const header = document.querySelector('.header');

    // Tier landing pages ship a permanently compact header (.scrolled in
    // the markup) — toggling it off at the top dropped the logo below the
    // header bar on phones.
    if (!header || header.hasAttribute('data-static-header')) return;

    let lastScroll = 0;

    window.addEventListener('scroll', function() {
        const currentScroll = window.pageYOffset;

        if (currentScroll > 50) {
            header.classList.add('scrolled');
        } else {
            header.classList.remove('scrolled');
        }

        lastScroll = currentScroll;
    });
}

/**
 * Scroll Animations (Intersection Observer)
 */
/**
 * EXTRA cards: on phones .services-grid-2x2 is a horizontal swipe carousel
 * (CSS). Add one dot per card under it, highlight the card in view, and let
 * a tap on a dot scroll to its card. The dots are hidden by CSS on wider
 * screens, where the cards are a 2x2 grid.
 */
function initServicesCarouselDots() {
    document.querySelectorAll('.services-grid-2x2, .partners-logos, .partners-valued-grid, #venue .venue-photos').forEach(function(grid) {
        const cards = Array.prototype.slice.call(grid.children);
        if (cards.length < 2) return;

        const dots = document.createElement('div');
        dots.className = 'services-dots';
        const labels = { en: 'Show card ', ru: 'Показать карточку ', el: 'Εμφάνιση κάρτας ' };
        const label = labels[getPageLang()];

        cards.forEach(function(card, i) {
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.className = 'services-dot';
            dot.setAttribute('aria-label', label + (i + 1));
            dot.addEventListener('click', function() {
                grid.scrollTo({ left: card.offsetLeft - cards[0].offsetLeft, behavior: 'smooth' });
            });
            dots.appendChild(dot);
        });
        grid.parentNode.insertBefore(dots, grid.nextSibling);

        function update() {
            const atEnd = grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 2;
            let active = cards.length - 1;
            if (!atEnd) {
                let best = Infinity;
                cards.forEach(function(card, i) {
                    const d = Math.abs(card.offsetLeft - cards[0].offsetLeft - grid.scrollLeft);
                    if (d < best) { best = d; active = i; }
                });
            }
            Array.prototype.forEach.call(dots.children, function(dot, i) {
                dot.classList.toggle('active', i === active);
                if (i === active) dot.setAttribute('aria-current', 'true');
                else dot.removeAttribute('aria-current');
            });
        }
        grid.addEventListener('scroll', update, { passive: true });
        update();
    });
}

function initAnimations() {
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const animatedElements = document.querySelectorAll('.feature-card, .service-card, .price-card, .coach-card, .schedule-day');

    if ('IntersectionObserver' in window) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.style.opacity = '1';
                    entry.target.style.transform = 'translateY(0)';
                    const shown = entry.target;
                    setTimeout(() => { shown.style.transitionDelay = ''; }, 700);
                    observer.unobserve(entry.target);
                }
            });
        }, {
            threshold: 0.1,
            rootMargin: '0px 0px -50px 0px'
        });

        animatedElements.forEach(el => {
            el.style.opacity = '0';
            el.style.transform = reduceMotion ? 'none' : 'translateY(12px)';
            const ease = 'cubic-bezier(0.23, 1, 0.32, 1)';
            el.style.transition = reduceMotion ? 'opacity 0.3s ease' : 'opacity 0.35s ' + ease + ', transform 0.35s ' + ease;
            // small stagger between neighbours, cleared once shown so hovers are not delayed
            const position = Array.prototype.indexOf.call(el.parentElement.children, el);
            if (!reduceMotion) el.style.transitionDelay = Math.min(position, 3) * 50 + 'ms';
            observer.observe(el);
        });
    }
}

/**
 * Fires a ViewContent/view_item event once when the visitor actually scrolls
 * the pricing section into view — signals "looked at prices but didn't act"
 * for retargeting, separate from Lead/InitiateCheckout which only fire once
 * someone starts the registration/payment flow.
 */
function initPricingViewTracking() {
    const pricingSection = document.getElementById('program');
    if (!pricingSection || !('IntersectionObserver' in window)) return;

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                if (typeof trackViewContent === 'function') {
                    trackViewContent({ name: 'pricing' });
                }
                observer.unobserve(entry.target);
            }
        });
    }, { threshold: 0.1 }); // #program is ~3100-3450px tall on phones, so 30% never fits a viewport

    observer.observe(pricingSection);
}

/**
 * Venue Gallery Modal
 */
const venueImages = [
    'assets/images/venue/court-1.jpg',
    'assets/images/venue/court-2.jpg',
    'assets/images/venue/court-3.jpg',
    'assets/images/venue/facilities.jpg',
    'assets/images/venue/clubhouse.jpg',
    'assets/images/venue/lounge.jpg'
];
let currentVenueSlide = 0;

function openVenueModal(index) {
    currentVenueSlide = index;
    const modal = document.getElementById('venueModal');
    const img = document.getElementById('venueModalImg');
    if (modal && img) {
        img.src = venueImages[index];
        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
    }
}

function closeVenueModal() {
    const modal = document.getElementById('venueModal');
    if (modal) {
        modal.classList.remove('active');
        document.body.style.overflow = '';
    }
}

function changeVenueSlide(direction) {
    currentVenueSlide += direction;
    if (currentVenueSlide >= venueImages.length) currentVenueSlide = 0;
    if (currentVenueSlide < 0) currentVenueSlide = venueImages.length - 1;

    const img = document.getElementById('venueModalImg');
    if (img) {
        img.src = venueImages[currentVenueSlide];
    }
}

// Close modal on escape key
document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        closeVenueModal();
        closeServiceBookingModal();
        closeLeadModal();
        if (typeof closeCoachModal === 'function') closeCoachModal();
    }
    if (e.key === 'ArrowRight') {
        changeVenueSlide(1);
    }
    if (e.key === 'ArrowLeft') {
        changeVenueSlide(-1);
    }
});

// Close modal on backdrop click
document.addEventListener('click', function(e) {
    const venueModal = document.getElementById('venueModal');
    const serviceBookingModal = document.getElementById('serviceBookingModal');
    if (e.target === venueModal) {
        closeVenueModal();
    }
    if (e.target === serviceBookingModal) {
        closeServiceBookingModal();
    }
    if (e.target === document.getElementById('leadModal')) {
        closeLeadModal();
    }
});

/**
 * Gallery Video Lightbox
 */
function openVideoLightbox(src) {
    const modal = document.getElementById('videoLightbox');
    const video = document.getElementById('videoLightboxPlayer');
    if (!modal || !video) return;

    video.src = src;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
    focusDialog(modal);
    video.play();
}

function closeVideoLightbox() {
    const modal = document.getElementById('videoLightbox');
    const video = document.getElementById('videoLightboxPlayer');
    if (!modal || !video) return;

    video.pause();
    video.removeAttribute('src');
    video.load();
    modal.classList.remove('active');
    document.body.style.overflow = '';
    restoreDialogFocus();
}

function toggleGallery() {
    const grid = document.querySelector('.gallery-grid');
    const btn = document.getElementById('galleryToggleBtn');
    if (!grid || !btn) return;

    const collapsed = grid.classList.toggle('collapsed');
    btn.textContent = collapsed ? btn.dataset.labelMore : btn.dataset.labelLess;
}

document.addEventListener('click', function(e) {
    const trigger = e.target.closest('.gallery-video');
    if (trigger) {
        const src = trigger.getAttribute('data-video-src');
        if (src) openVideoLightbox(src);
        return;
    }
    if (e.target.id === 'videoLightbox') closeVideoLightbox();
});

document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') closeVideoLightbox();
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const trigger = e.target.closest('.gallery-video');
    if (trigger) {
        e.preventDefault();
        const src = trigger.getAttribute('data-video-src');
        if (src) openVideoLightbox(src);
    }
});

/**
 * Active Navigation Link Highlight
 */
function initActiveNavHighlight() {
    const sections = document.querySelectorAll('section[id]');
    const navLinks = document.querySelectorAll('.nav-link');

    window.addEventListener('scroll', function() {
        let current = '';
        const headerHeight = document.querySelector('.header').offsetHeight;

        sections.forEach(section => {
            const sectionTop = section.offsetTop - headerHeight - 100;
            const sectionBottom = sectionTop + section.offsetHeight;

            if (window.pageYOffset >= sectionTop && window.pageYOffset < sectionBottom) {
                current = section.getAttribute('id');
            }
        });

        navLinks.forEach(link => {
            link.classList.remove('active');
            if (link.getAttribute('href') === `#${current}`) {
                link.classList.add('active');
            }
        });
    });
}

// Initialize active nav highlight
initActiveNavHighlight();

// Registration now goes straight through direct Stripe Payment Links (see
// index.html) instead of this custom lead-capture modal — the modal, its
// open/close helpers and its submit handler were removed along with it.
document.addEventListener('DOMContentLoaded', function() {
    // Service Booking Form Submission
    const serviceBookingForm = document.getElementById('serviceBookingForm');
    if (serviceBookingForm) {
        serviceBookingForm.addEventListener('submit', function(e) {
            e.preventDefault();
            if (isBotSubmission(this)) return;

            // Collect form data
            const formData = new FormData(this);
            const data = {
                type: 'service',
                service: formData.get('serviceName'),
                price: formData.get('servicePrice'),
                name: formData.get('serviceBookingName'),
                phone: formData.get('serviceBookingPhone'),
                email: formData.get('serviceBookingEmail'),
                notes: formData.get('serviceBookingNotes'),
                lang: document.documentElement.lang || 'en'
            };

            // Отправляем данные в Google Sheets + Telegram
            sendToGoogleSheets(data).catch(err => {
                console.log('Send error:', err);
                showSendFailed(document.querySelector('#serviceBookingModal .massage-booking-modal-content'));
            });

            // Track service booking event
            if (typeof trackBooking === 'function') {
                trackBooking(data.service, parseFloat(data.price) || 0);
            }

            // Determine language
            const lang = getPageLang();
            const hourText = { en: 'hour', ru: 'час', el: 'ώρα' };

            const priceText = data.service.includes('hour') || data.service.includes('час') || data.service.includes('ώρα')
                ? `€${data.price} / ${hourText[lang]}`
                : `€${data.price}`;

            const T = {
                en: {
                    heading: 'Booking Request Submitted!', thanks: 'Thank you', next: 'What\'s Next?',
                    contactSoon: 'We will contact you shortly to confirm your booking.', contactAt: 'We will contact you at:',
                    note: 'Note:', noteText: 'Payment will be arranged after confirmation.', close: 'Close'
                },
                ru: {
                    heading: 'Запрос отправлен!', thanks: 'Спасибо', next: 'Что дальше?',
                    contactSoon: 'Мы свяжемся с вами в ближайшее время для подтверждения бронирования.', contactAt: 'Мы свяжемся с вами по:',
                    note: 'Примечание:', noteText: 'Оплата будет произведена после подтверждения.', close: 'Закрыть'
                },
                el: {
                    heading: 'Το Αίτημα Κράτησης Στάλθηκε!', thanks: 'Ευχαριστούμε', next: 'Τι Ακολουθεί;',
                    contactSoon: 'Θα επικοινωνήσουμε μαζί σας σύντομα για να επιβεβαιώσουμε την κράτησή σας.', contactAt: 'Θα επικοινωνήσουμε μαζί σας στο:',
                    note: 'Σημείωση:', noteText: 'Η πληρωμή θα κανονιστεί μετά την επιβεβαίωση.', close: 'Κλείσιμο'
                }
            }[lang];

            // Show success message
            const modalContent = document.querySelector('#serviceBookingModal .massage-booking-modal-content');
            modalContent.innerHTML = `
                <button class="massage-modal-close" onclick="closeServiceBookingModal()">&times;</button>
                <div class="payment-success">
                    <div class="payment-success-icon">✓</div>
                    <h2>${T.heading}</h2>
                    <p class="payment-success-subtitle">${T.thanks}, ${data.name}!</p>

                    <div class="payment-details-box">
                        <h3>${T.next}</h3>
                        <p class="payment-camp">${data.service} — ${priceText}</p>

                        <div class="massage-booking-success-info">
                            <p>${T.contactSoon}</p>
                            <p><strong>${T.contactAt}</strong></p>
                            <p>📞 ${data.phone}<br>✉️ ${data.email}</p>
                        </div>

                        <div class="payment-note">
                            <strong>${T.note}</strong> ${T.noteText}
                        </div>
                    </div>

                    <button onclick="closeServiceBookingModal()" class="btn btn-primary btn-block">
                        ${T.close}
                    </button>
                </div>
            `;
        });
    }

});

// Coach application ("Apply as a coach" in the coaches section). Sent to the forms
// Apps Script as a service row (Service Bookings sheet + Telegram). The address goes
// only into Notes, not `email`, so the script doesn't mail a booking confirmation.
let coachModalTemplate = null;

function openCoachForm() {
    const modal = document.getElementById('coachModal');
    if (!modal) return;
    const content = modal.querySelector('.massage-booking-modal-content');
    if (coachModalTemplate === null) coachModalTemplate = content.innerHTML;
    else content.innerHTML = coachModalTemplate;
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
    focusDialog(modal);
}

function closeCoachModal() {
    const modal = document.getElementById('coachModal');
    if (modal && modal.classList.contains('active')) {
        modal.classList.remove('active');
        document.body.style.overflow = '';
        restoreDialogFocus();
    }
}

document.addEventListener('click', function(e) {
    if (e.target === document.getElementById('coachModal')) closeCoachModal();
});

// CV file (PDF/image, up to 5 MB) is sent as base64 in `cvFile`; the forms
// Apps Script saves it to the Drive folder "Coach CVs" and puts the link in Notes.
const COACH_CV_MAX_BYTES = 5 * 1024 * 1024;

function readFileAsBase64(file) {
    return new Promise(function(resolve, reject) {
        const r = new FileReader();
        r.onload = function() { resolve(String(r.result).split(',')[1] || ''); };
        r.onerror = reject;
        r.readAsDataURL(file);
    });
}

document.addEventListener('submit', async function(e) {
    if (e.target.id !== 'coachForm') return;
    e.preventDefault();
    const form = e.target;
    if (isBotSubmission(form)) return;
    const modalContent = form.closest('.massage-booking-modal-content');
    const f = new FormData(form);
    const cv = f.get('coachCv');
    const hasCv = cv && cv.size > 0;
    if (hasCv && cv.size > COACH_CV_MAX_BYTES) {
        const hint = document.getElementById('coachCvHint');
        if (hint) { hint.textContent = ({ ru: 'Файл больше 5 МБ. Прикрепите файл поменьше или пришлите его на thepadelcampcy@gmail.com.', el: 'Το αρχείο ξεπερνά τα 5 MB. Επισυνάψτε μικρότερο αρχείο ή στείλτε το στο thepadelcampcy@gmail.com.' })[getPageLang()] || 'This file is over 5 MB. Please attach a smaller file or email it to thepadelcampcy@gmail.com.'; hint.style.color = '#c0392b'; hint.style.opacity = '1'; }
        return;
    }
    const btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;

    const notes = ['Coach application'];
    notes.push('Email: ' + (f.get('coachEmail') || '').trim());
    if (f.get('coachCity')) notes.push('City/country: ' + f.get('coachCity'));
    notes.push('English: ' + (f.get('coachEnglish') || '-'));
    notes.push('Experience: ' + (f.get('coachExperience') || '').trim());
    if (f.get('coachInstagram')) notes.push('Instagram: ' + String(f.get('coachInstagram')).trim());
    if (hasCv) notes.push('CV file: ' + cv.name);

    const payload = {
        type: 'service',
        service: 'COACH APPLICATION',
        price: '0',
        name: f.get('coachName'),
        phone: f.get('coachPhone') || '',
        notes: notes.join('\n'),
        lang: document.documentElement.lang || 'en'
    };
    try {
        if (hasCv) payload.cvFile = { name: cv.name, type: cv.type || 'application/octet-stream', data: await readFileAsBase64(cv) };
    } catch (err) {
        console.log('CV read error:', err);
    }

    sendToGoogleSheets(payload).catch(err => {
        console.log('Send error:', err);
        showSendFailed(modalContent);
    });

    const T = {
        en: { heading: 'Thank you!', text: 'We have received your application and will get back to you by email.', close: 'Close' },
        ru: { heading: 'Спасибо!', text: 'Мы получили вашу заявку и ответим вам по email.', close: 'Закрыть' },
        el: { heading: 'Ευχαριστούμε!', text: 'Λάβαμε την αίτησή σας και θα σας απαντήσουμε με email.', close: 'Κλείσιμο' }
    }[getPageLang()];
    modalContent.innerHTML = `
        <button class="massage-modal-close" onclick="closeCoachModal()">&times;</button>
        <div class="payment-success">
            <div class="payment-success-icon">✓</div>
            <h2>${T.heading}</h2>
            <p class="payment-success-subtitle">${T.text}</p>
            <button onclick="closeCoachModal()" class="btn btn-primary btn-block">${T.close}</button>
        </div>
    `;
});

// Notify form: the morning/evening question only applies to the 5-day camp.
document.addEventListener('change', function(e) {
    if (e.target.name !== 'leadFormat') return;
    const group = document.getElementById('leadTimeGroup');
    if (!group) return;
    const weekendOnly = e.target.value === 'Weekend camp';
    group.style.display = weekendOnly ? 'none' : '';
    if (weekendOnly) group.querySelectorAll('input').forEach(i => { i.checked = false; });
});

// Lead form submission. Delegated, because openLeadForm() re-creates the
// form from its template after a previous submit.
document.addEventListener('submit', function(e) {
    if (e.target.id !== 'leadForm') return;
    e.preventDefault();
    const form = e.target;
    if (isBotSubmission(form)) return;

    const modalContent = form.closest('.massage-booking-modal-content');
    const formData = new FormData(form);
    const camp = formData.get('leadCamp');
    const email = (formData.get('leadEmail') || '').trim();
    const notes = ['Lead: signed up via Notify me (wants updates on camps and events)'];
    // Next-camp survey (format / time / weeks / city). Goes into Notes as one line
    // per question, so the forms Apps Script needs no change; pages without these
    // fields (not yet ported) simply send nothing extra.
    const format = formData.get('leadFormat');
    const time = formData.get('leadTime');
    if (format) notes.push('Format: ' + format + (time && format !== 'Weekend camp' ? ' (' + time + ')' : ''));
    const weeks = formData.getAll('leadWeeks');
    if (weeks.length) notes.push('Weeks: ' + weeks.join(', '));
    const cities = formData.getAll('leadCity');
    if (cities.length) notes.push('City: ' + cities.join(', '));
    if (email) notes.push('Email: ' + email);

    // Email goes in notes and in `leadEmail`, not in `email`: the service handler mails a
    // "Your Booking Confirmed!" letter to `email`, which is wrong for a lead. The script
    // reads `leadEmail` and sends a short "You're on the list" letter instead.
    sendToGoogleSheets({
        type: 'service',
        service: 'LEAD',
        price: '0',
        name: formData.get('leadName'),
        phone: formData.get('leadPhone'),
        leadEmail: email,
        notes: notes.join('\n'),
        lang: document.documentElement.lang || 'en'
    }).catch(err => {
        console.log('Send error:', err);
        showSendFailed(modalContent);
    });

    if (typeof trackRegistration === 'function') {
        trackRegistration({ type: 'lead_details', camp: camp, value: 0 });
    }

    const T = {
        en: { heading: 'Thank you!', text: 'We\'ll keep you posted about upcoming camps, events and Early Bird offers.', wa: 'Or message us now', close: 'Close' },
        ru: { heading: 'Спасибо!', text: 'Будем сообщать вам о новых лагерях, событиях и скидках Early Bird.', wa: 'Или напишите нам сейчас', close: 'Закрыть' },
        el: { heading: 'Ευχαριστούμε!', text: 'Θα σας ενημερώνουμε για τα επόμενα camps, τις εκδηλώσεις και τις προσφορές Early Bird.', wa: 'Ή στείλτε μας μήνυμα τώρα', close: 'Κλείσιμο' }
    }[getPageLang()];

    // Ready-made first message so the visitor doesn't have to write one
    const waText = {
        en: {
            morning_camp: 'Hi! I\'d like more details about the Morning Camp.',
            evening_camp: 'Hi! I\'d like more details about the Evening Camp.',
            weekend_camp: 'Hi! I\'d like more details about the Weekend Camp.'
        },
        ru: {
            morning_camp: 'Добрый день! Расскажите, пожалуйста, подробнее об утреннем лагере.',
            evening_camp: 'Добрый день! Расскажите, пожалуйста, подробнее о вечернем лагере.',
            weekend_camp: 'Добрый день! Расскажите, пожалуйста, подробнее о лагере выходного дня.'
        },
        el: {
            morning_camp: 'Γεια σας! Θα ήθελα περισσότερες λεπτομέρειες για το Πρωινό Camp.',
            evening_camp: 'Γεια σας! Θα ήθελα περισσότερες λεπτομέρειες για το Βραδινό Camp.',
            weekend_camp: 'Γεια σας! Θα ήθελα περισσότερες λεπτομέρειες για το Σαββατοκύριακο Camp.'
        }
    }[getPageLang()][camp];
    const waHref = 'https://wa.me/35797497756' + (waText ? '?text=' + encodeURIComponent(waText) : '');

    modalContent.innerHTML = `
        <button class="massage-modal-close" onclick="closeLeadModal()">&times;</button>
        <div class="payment-success">
            <div class="payment-success-icon">✓</div>
            <h2>${T.heading}</h2>
            <p class="payment-success-subtitle">${T.text}</p>
            <a href="${waHref}" class="btn btn-ghost btn-block" target="_blank" rel="noopener nofollow">${T.wa}</a>
            <button onclick="closeLeadModal()" class="btn btn-primary btn-block schedule-lead">${T.close}</button>
        </div>
    `;
});

/**
 * Language switch keeps the reader in place: remember the innermost section/card
 * on screen (and which "Show more" blocks are open) and restore it on the other page.
 */
(function() {
    const KEY = 'lang_switch_pos';
    const anchors = () => document.querySelectorAll('main section[id], .program-content[id]');

    document.addEventListener('click', function(e) {
        const link = e.target.closest && e.target.closest('.lang-switch a, .lang-switch-mobile a');
        if (!link) return;
        let best = null, bestH = Infinity;
        anchors().forEach(el => {
            const r = el.getBoundingClientRect();
            if (r.top <= 0 && r.bottom > 0 && r.height < bestH) { best = el; bestH = r.height; }
        });
        const open = [];
        document.querySelectorAll('.program-details-block').forEach((b, i) => { if (b.classList.contains('active')) open.push(i); });
        try {
            const max = document.documentElement.scrollHeight - window.innerHeight;
            sessionStorage.setItem(KEY, JSON.stringify({
                id: best && best.id,
                offset: best ? -best.getBoundingClientRect().top : 0,
                ratio: max > 0 ? window.pageYOffset / max : 0,
                open: open
            }));
        } catch (err) {}
    });

    let saved = null;
    try {
        saved = JSON.parse(sessionStorage.getItem(KEY));
        sessionStorage.removeItem(KEY);
    } catch (err) {}
    if (!saved || location.hash) return;

    document.addEventListener('DOMContentLoaded', function() {
        const blocks = document.querySelectorAll('.program-details-block');
        (saved.open || []).forEach(i => {
            const btn = blocks[i] && blocks[i].querySelector('.btn-view-details');
            if (btn) btn.click();
        });
        const restore = function() {
            const el = saved.id && document.getElementById(saved.id);
            if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.pageYOffset + saved.offset);
            else window.scrollTo(0, saved.ratio * (document.documentElement.scrollHeight - window.innerHeight));
        };
        restore();
        // images/fonts shift the layout - restore once more after load unless the reader already scrolled
        let touched = false;
        ['touchstart', 'wheel', 'keydown'].forEach(t => window.addEventListener(t, () => { touched = true; }, { once: true, passive: true }));
        window.addEventListener('load', function() { if (!touched) restore(); });
    });
})();
