// Download button: shows the install steps for the visitor's device. Phones allow no automatic install from a page.
(() => {
    const ua = navigator.userAgent;
    const isIos = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); // iPads say they are Macs
    const isAndroid = /Android/.test(ua);
    // Browsers inside other apps cannot add to the home screen.
    const inApp = (isIos || isAndroid) && /Instagram|FBAN|FBAV|FB_IAB|TikTok|musical_ly|; wv\)/.test(ua);
    const show = inApp ? ['inapp'] : isIos ? ['ios'] : isAndroid ? ['android'] : ['desktop', 'ios', 'android'];
    const dialog = document.getElementById('install');
    for (const block of dialog.querySelectorAll('[data-steps]')) block.hidden = !show.includes(block.dataset.steps);
    document.getElementById('open-app').hidden = inApp;
    for (const button of document.querySelectorAll('[data-download]')) button.addEventListener('click', () => dialog.showModal());
    if (new URLSearchParams(location.search).has('kurulum')) dialog.showModal(); // link in the invitation e-mail
})();
