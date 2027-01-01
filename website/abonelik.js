(() => {
    const message = document.getElementById('message');
    const button = document.getElementById('unsubscribe');
    const params = new URLSearchParams(location.search);
    if (!params.get('m') || !params.get('t')) {
        message.textContent = 'Bu bağlantı eksik. Lütfen e-postadaki bağlantıyı yeniden açın.';
        button.hidden = true;
        return;
    }
    button.addEventListener('click', async () => {
        button.disabled = true;
        try {
            const query = new URLSearchParams({ m: params.get('m'), t: params.get('t') });
            const response = await fetch(`https://mdcvljbbnoxqsfwcjvqz.supabase.co/functions/v1/weekly-summary?${query}`, { method: 'POST' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            message.textContent = 'Abonelikten çıktınız. Artık haftalık özet ve kutlama e-postası göndermeyeceğiz.';
            button.hidden = true;
        } catch (error) {
            console.warn('Unsubscribe failed:', error);
            message.textContent = 'İşlem tamamlanamadı. Lütfen tekrar deneyin veya bize yazın.';
            button.disabled = false;
        }
    });
})();
