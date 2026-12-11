// The website in Arabic (client/i18n.js): fixed texts, texts with names and numbers, and English kept as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tr, AR } from './client/i18n.js';

test('fixed texts are translated, unknown texts are left alone', () => {
  assert.equal(tr('Settings', 'ar'), 'الإعدادات');
  assert.equal(tr('  Upload  ', 'ar'), '  ارفع  ', 'spaces around are kept');
  assert.equal(tr('Settings', 'en'), 'Settings', 'English stays English');
  assert.equal(tr('Monster vol 1.cbz', 'ar'), 'Monster vol 1.cbz', 'file names are never changed');
  assert.equal(tr('Sync now', 'ar'), 'Sync now', 'Kindle button names stay as the Kindle shows them');
});

test('texts with names and numbers', () => {
  assert.equal(tr('Monster.azw3: making it Kindle-friendly... 42%', 'ar'), 'Monster.azw3: نجهّزه للكندل... 42%');
  assert.equal(tr('book.epub: cancelled (nothing was kept)', 'ar'), 'book.epub: أُلغي (لم يُحفظ شيء)');
  assert.equal(tr('3 files ready. You can change names before sending.', 'ar'), '3 ملف جاهز. يمكنك تغيير الأسماء قبل الإرسال.');
  assert.equal(tr('The Kindle has not synced yet. Its first sync will bring 2 file(s) and your settings and sleep screen.', 'ar'),
    'لم يُزامن الكندل بعد. أول مزامنة ستجلب 2 ملف وإعداداتك وشاشة النوم.');
  assert.equal(tr('Change "Default font size for new books" on the Kindle', 'ar'), 'غيّر "حجم الخط الافتراضي للكتب الجديدة" على الكندل');
  assert.equal(tr('Delete "books/a.epub" permanently? This cannot be undone.', 'ar'), 'حذف "books/a.epub" نهائيًا؟ لا يمكن التراجع.');
});

test('every translation is filled in', () => {
  for (const [en, ar] of Object.entries(AR)) assert.ok(typeof ar === 'string' && ar.length > 0, en);
});
