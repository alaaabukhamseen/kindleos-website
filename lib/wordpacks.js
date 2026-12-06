// The words Hangman and Barra Alsalfa play with. The website keeps them, so new words do not need a new
// KindleOS release: the Kindle downloads them at the next sync and keeps a copy.
//
// The same lists ship inside the plugin (hangman/words.lua and barra/logic.lua). Those are only the fallback
// for a Kindle that has never synced: once the website has a set, the Kindle uses that instead.
import { createHash } from 'node:crypto';
import { readJson } from './store.js';

export const GAMES = ['hangman', 'barra'];
export const LANGS = ['en', 'ar'];
export const LIMITS = { categories: 40, words: 200, word: 60, category: 40 };

export const DEFAULT_PACKS = {
  hangman: {
    en: [
      { category: 'Animals', words: ['elephant', 'giraffe', 'dolphin', 'penguin', 'kangaroo', 'crocodile', 'butterfly', 'squirrel', 'octopus', 'camel', 'falcon', 'hedgehog', 'leopard', 'zebra'] },
      { category: 'Food', words: ['pizza', 'chocolate', 'sandwich', 'pancake', 'watermelon', 'spaghetti', 'strawberry', 'cheese', 'coffee', 'avocado', 'pineapple', 'omelette', 'dates', 'hummus'] },
      { category: 'Countries', words: ['egypt', 'morocco', 'japan', 'brazil', 'canada', 'germany', 'jordan', 'kuwait', 'norway', 'turkey', 'argentina', 'australia', 'indonesia', 'tunisia'] },
      { category: 'Jobs', words: ['teacher', 'doctor', 'engineer', 'pilot', 'farmer', 'dentist', 'carpenter', 'firefighter', 'journalist', 'pharmacist', 'electrician', 'architect', 'librarian', 'baker'] },
      { category: 'Things', words: ['umbrella', 'telescope', 'bicycle', 'lantern', 'suitcase', 'keyboard', 'mirror', 'backpack', 'compass', 'candle', 'notebook', 'blanket', 'ladder', 'bookshelf'] },
    ],
    ar: [
      { category: 'حيوانات', words: ['جمل', 'أسد', 'فيل', 'زرافة', 'دلفين', 'نمر', 'حصان', 'ثعلب', 'سلحفاة', 'عصفور', 'غزال', 'صقر', 'فراشة', 'أرنب'] },
      { category: 'أكل', words: ['كبسة', 'فلافل', 'شاورما', 'حمص', 'تمر', 'قهوة', 'بطيخ', 'مندي', 'كنافة', 'عصير', 'برتقال', 'مكرونة', 'سمبوسة', 'لقيمات'] },
      { category: 'دول', words: ['مصر', 'السعودية', 'الكويت', 'قطر', 'المغرب', 'تونس', 'الأردن', 'عمان', 'اليابان', 'البرازيل', 'تركيا', 'العراق', 'لبنان', 'الإمارات'] },
      { category: 'مهن', words: ['معلم', 'طبيب', 'مهندس', 'طيار', 'مزارع', 'صيدلي', 'نجار', 'شرطي', 'محاسب', 'طباخ', 'حداد', 'ممرض', 'صحفي', 'خياط'] },
      { category: 'أشياء', words: ['مظلة', 'كرسي', 'مفتاح', 'مرآة', 'هاتف', 'كتاب', 'ساعة', 'نظارة', 'حقيبة', 'سيارة', 'شمعة', 'سرير', 'مكتبة', 'قلم'] },
    ],
  },
  barra: {
    en: [
      { category: 'Food', words: ['pizza', 'burger', 'sushi', 'pasta', 'falafel', 'shawarma', 'kabsa', 'pancakes', 'ice cream', 'salad', 'tacos', 'steak'] },
      { category: 'Places', words: ['airport', 'hospital', 'school', 'restaurant', 'supermarket', 'park', 'beach', 'mosque', 'library', 'stadium', 'hotel', 'cinema'] },
      { category: 'Animals', words: ['camel', 'lion', 'elephant', 'cat', 'bear', 'falcon', 'horse', 'fox', 'dolphin', 'tiger', 'donkey', 'penguin'] },
      { category: 'Jobs', words: ['doctor', 'teacher', 'pilot', 'policeman', 'engineer', 'chef', 'barber', 'carpenter', 'journalist', 'lawyer', 'driver', 'farmer'] },
      { category: 'Things', words: ['key', 'umbrella', 'watch', 'glasses', 'chair', 'mirror', 'suitcase', 'air conditioner', 'fridge', 'phone', 'car', 'bed'] },
      { category: 'Cities', words: ['Mecca', 'Dubai', 'Cairo', 'Riyadh', 'Paris', 'London', 'Tokyo', 'Istanbul', 'Kuwait City', 'Amman', 'Muscat', 'Doha'] },
      { category: 'Sports', words: ['football', 'swimming', 'tennis', 'basketball', 'running', 'boxing', 'diving', 'horse riding', 'archery', 'chess', 'billiards', 'skiing'] },
      { category: 'Characters', words: ['Superman', 'Santa Claus', 'Cinderella', 'Aladdin', 'Sinbad', 'Ali Baba', 'Sleeping Beauty', 'Spider-Man', 'the Genie', 'the Pirate', 'the Wizard', 'the Knight'] },
    ],
    ar: [
      { category: 'أكلات', words: ['كبسة', 'مندي', 'مطبق', 'شاورما', 'كنافة', 'فلافل', 'برجر', 'بيتزا', 'مكرونة', 'سمبوسة', 'حمص', 'فتة'] },
      { category: 'أماكن', words: ['مطار', 'مستشفى', 'مدرسة', 'مطعم', 'سوق', 'حديقة', 'شاطئ', 'مسجد', 'مكتبة', 'ملعب', 'فندق', 'سينما'] },
      { category: 'حيوانات', words: ['جمل', 'أسد', 'فيل', 'قطة', 'دب', 'صقر', 'حصان', 'ثعلب', 'دلفين', 'نمر', 'حمار', 'بطريق'] },
      { category: 'مهن', words: ['طبيب', 'معلم', 'طيار', 'شرطي', 'مهندس', 'طباخ', 'حلاق', 'نجار', 'صحفي', 'محامي', 'سائق', 'مزارع'] },
      { category: 'أشياء', words: ['مفتاح', 'مظلة', 'ساعة', 'نظارة', 'كرسي', 'مرآة', 'شنطة', 'مكيف', 'ثلاجة', 'جوال', 'سيارة', 'سرير'] },
      { category: 'مدن', words: ['مكة', 'دبي', 'القاهرة', 'الرياض', 'باريس', 'لندن', 'طوكيو', 'اسطنبول', 'الكويت', 'عمّان', 'مسقط', 'الدوحة'] },
      { category: 'رياضة', words: ['كرة القدم', 'سباحة', 'تنس', 'كرة السلة', 'جري', 'ملاكمة', 'غوص', 'فروسية', 'رماية', 'شطرنج', 'بلياردو', 'تزلج'] },
      { category: 'شخصيات', words: ['سوبرمان', 'بابا نويل', 'سندريلا', 'علاء الدين', 'سندباد', 'علي بابا', 'الأميرة النائمة', 'رجل العنكبوت', 'الجني', 'القرصان', 'الساحر', 'الفارس'] },
    ],
  },
};

// Hangman needs a word whose every letter can be tapped on the Kindle's keyboard (spaces are fine): a hyphen, an
// accent, a digit or an apostrophe could never be guessed, so such a word could never be won.
const HANGMAN_WORD = {
  en: /^(?=.*[A-Za-z])[A-Za-z ]+$/,
  ar: /^(?=.*[\u0621-\u063A\u0641-\u064A])[\u0621-\u063A\u0640-\u0652\u0671 ]+$/,
};

const text = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function validateList(list, name, errors) {
  if (!Array.isArray(list) || list.length === 0) {
    errors.push(`${name}: needs at least one category`);
    return null;
  }
  if (list.length > LIMITS.categories) {
    errors.push(`${name}: at most ${LIMITS.categories} categories`);
    return null;
  }
  const out = [];
  for (const [i, cat] of list.entries()) {
    const where = `${name}, category ${i + 1}`;
    if (!cat || typeof cat !== 'object' || Array.isArray(cat)) {
      errors.push(`${where}: not a category`);
      return null;
    }
    const category = text(cat.category, LIMITS.category);
    if (!category) {
      errors.push(`${where}: give it a name`);
      return null;
    }
    if (!Array.isArray(cat.words)) {
      errors.push(`${where} (${category}): needs words`);
      return null;
    }
    const seen = new Set();
    const words = [];
    const [game, lang] = name.split('.');
    for (const raw of cat.words) {
      const word = text(raw, LIMITS.word);
      if (!word) continue;
      if (game === 'hangman' && !HANGMAN_WORD[lang]?.test(word)) {
        errors.push(`${where} (${category}): "${word}" cannot be played in Hangman (${lang === 'ar' ? 'Arabic' : 'English'} letters and spaces only, no digits, hyphens or accents)`);
        return null;
      }
      const key = word.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      words.push(word);
    }
    if (!words.length) {
      errors.push(`${where} (${category}): add at least one word`);
      return null;
    }
    if (words.length > LIMITS.words) {
      errors.push(`${where} (${category}): at most ${LIMITS.words} words`);
      return null;
    }
    out.push({ category, words });
  }
  return out;
}

/** Check a whole set of packs. Returns { ok, value } or { ok: false, errors: [...] }. */
export function validatePacks(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['the words must be a set of lists'] };
  }
  const value = {};
  for (const [game, byLang] of Object.entries(input)) {
    if (!GAMES.includes(game)) {
      errors.push(`${game}: unknown game`);
      continue;
    }
    if (!byLang || typeof byLang !== 'object' || Array.isArray(byLang)) {
      errors.push(`${game}: must hold lists by language`);
      continue;
    }
    for (const [lang, list] of Object.entries(byLang)) {
      if (!LANGS.includes(lang)) {
        errors.push(`${game}.${lang}: unknown language`);
        continue;
      }
      const checked = validateList(list, `${game}.${lang}`, errors);
      if (checked) (value[game] ||= {})[lang] = checked;
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** A short fingerprint of the words. The Kindle downloads them again only when this changes. */
export const packsRevision = (packs) => createHash('sha1').update(JSON.stringify(packs)).digest('hex').slice(0, 12);

/** The words the website should serve: what was saved, or the built-in set when nothing was saved (or it is broken). */
export async function currentPacks() {
  const doc = await readJson('wordpacks');
  const v = validatePacks(doc?.packs);
  return v.ok ? v.value : DEFAULT_PACKS;
}
