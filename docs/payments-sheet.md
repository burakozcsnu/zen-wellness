# Payments and attendance from the Google Sheet

The sheet "ÜYE DATABASE" is the master. The app only reads it: the trainer opens a client, tab **Ödemeler**, and the `payments-sheet`
function fetches the sheet at that moment (again every minute while the tab is open). Nothing is stored in the database and nothing is written to the sheet.
The days clients came ("Geldi", last week, no names or amounts) mark their cards and stay on the trainer's device until logout, so they show even when Google does not answer. A slow or failed answer is asked again up to 3 times, then every minute.
Clients see only their own remaining sessions and package size on **Bugün** (no prices, payments or dates), and only when their name is on one card and one row of the sheet. A row belongs to a client when **Ad Soyad** in the sheet equals the name on the client card (capitals and extra spaces do not matter); everybody else is ignored.

## Connect the sheet (once, by its owner)

1. Open the sheet > Extensions > Apps Script. Delete what is there and paste:

   ```js
   // Uygulamanın okuduğu adres (değiştirmeyin)
   function doGet() {
     const read = name => SpreadsheetApp.getActive().getSheetByName(name).getDataRange().getDisplayValues();
     return ContentService.createTextOutput(JSON.stringify({
       ogrenciler: read('Öğrenciler'), seanslar: read('Seans Geçmişi'), odemeler: read('Ödemeler')
     })).setMimeType(ContentService.MimeType.JSON);
   }

   // Tabloda her değişiklikte kendiliğinden çalışır.
   function onEdit() {
     const lock = LockService.getDocumentLock();
     lock.waitLock(20000);
     try {
       tarihleriDuzelt('Seans Geçmişi');
       tarihleriDuzelt('Ödemeler');
       SpreadsheetApp.flush();
       paketleriKaydet();
     } finally { lock.releaseLock(); }
   }

   // "26.12.2026" yazılınca metin kalmasın, gerçek tarih olsun.
   function tarihleriDuzelt(sayfa) {
     const sheet = SpreadsheetApp.getActive().getSheetByName(sayfa);
     sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues().forEach(([value], index) => {
       const parts = typeof value === 'string' && value.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
       if (!parts) return;
       const [day, month, year] = parts.slice(1).map(Number);
       const date = new Date(year, month - 1, day);
       if (date.getDate() === day && date.getMonth() === month - 1) sheet.getRange(index + 1, 1).setValue(date).setNumberFormat('dd.mm.yyyy');
     });
   }

   // Yeni paket başlayınca o günkü paket boyunu ve fiyatı "Paketler" sayfasına yazar. Eski satırlara dokunmaz.
   function paketleriKaydet() {
     const ss = SpreadsheetApp.getActive();
     const genel = ss.getSheetByName('Fiyatlar').getRange('B1').getValue();
     const paketler = ss.getSheetByName('Paketler');
     const kayitli = {};
     paketler.getDataRange().getValues().slice(1).forEach(row => { kayitli[row[1]] = (kayitli[row[1]] || 0) + Number(row[2]); });
     const [baslik, ...ogrenciler] = ss.getSheetByName('Öğrenciler').getDataRange().getValues();
     const yer = ad => { const i = baslik.indexOf(ad); if (i < 0) throw new Error('Sütun bulunamadı: ' + ad); return i; };
     const [ad, boy, kullanilan, ozel] = ['Ad Soyad', 'Paket Seans', 'Kullanılan Seans', 'Özel Ücret'].map(yer);
     ogrenciler.forEach(row => {
       const seans = Number(row[boy]), ucret = row[ozel] === '' ? genel : row[ozel];
       if (!row[ad] || !(seans > 0) || typeof ucret !== 'number') return;
       for (let toplam = kayitli[row[ad]] || 0; toplam < Number(row[kullanilan]); toplam += seans) paketler.appendRow([new Date(), row[ad], seans, ucret]);
     });
   }
   ```
2. Deploy > New deployment > type **Web app**. Execute as: **Me**. Who has access: **Anyone**. Deploy, allow access, copy the web app address.
3. The address works like a password: anybody who has it can read the sheet. Never put it in chat, mail or the repo.
   Supabase dashboard > Edge Functions > Secrets > add `SHEET_URL` with the address as its value.
4. Turn off link sharing of the sheet itself: Share > General access > **Restricted**. The app keeps working.

If the address leaks: Apps Script > Deploy > Manage deployments > Archive, make a new deployment and replace `SHEET_URL`.

Do not rename the three tabs or their headings; the app then says the sheet could not be read instead of showing wrong numbers.

Deploy the function (not done by CI): `npx supabase functions deploy payments-sheet --use-api --no-verify-jwt` (it checks the trainer's login itself).

## Prices and packages in the sheet

- Price for everybody: `Fiyatlar!B1`. A client's own price: column **Özel Ücret** in Öğrenciler (empty = everybody's price).
- The script's `onEdit` writes a row in **Paketler** (size and price of that day) when a client's sessions reach a new package. Recorded packages never change with a later price or package size.
  Until a package is recorded, the formulas in Öğrenciler (Kalan Seans, Toplam Ücret, Kalan Borç) use the current price and size.
- Used sessions: **Geldi** and **İptal** count, on purpose. **Mazeretli İptal** does not (the make-up session is entered as Geldi).
- `onEdit` also turns dates typed as text (26.12.2026) into real dates.
