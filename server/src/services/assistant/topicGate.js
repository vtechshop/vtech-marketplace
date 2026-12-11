import Product from '../../models/Product.js';
import Category from '../../models/Category.js';
import productService from '../product.service.js';
import escapeRegex from '../../utils/escapeRegex.js';
import { CHANNELS } from '../../constants/status.js';

/**
 * ==========================================================================
 *  "ASK AI" — IS THIS A SHOPPING QUESTION?
 * ==========================================================================
 *
 * Every question sent to the model costs tokens, and most of what is not about
 * shopping here ("write me a poem", "who won the match", "hi") the model would
 * only decline anyway. So before the model is asked, the question is checked
 * here — cheaply, without the model:
 *
 *   GREETING   "hi", "thanks", "ok da"         -> a fixed welcome, no model
 *   SHOPPING   shopping words, an order number,
 *              or a word of a live product,
 *              brand or category name           -> the model answers
 *   FOLLOW_UP  a short reply pointing back at an
 *              answer ("the second one", "athu") -> the model answers
 *   OFF_TOPIC  anything else                     -> a fixed reply, no model
 *
 * A fixed reply never takes a question from the person's daily allowance.
 *
 * WHEN IN DOUBT, IT LETS THE QUESTION THROUGH. Shopping words in English,
 * Tamil and Tamil written in English letters; any word of a live product name
 * counts. A question wrongly let through costs one model call, which the
 * model's own instruction then declines; a shopping question wrongly refused
 * is a shopper turned away.
 *
 * NOTHING IS KEPT OR LOGGED: the question is read here and forgotten.
 */

export const TOPIC = Object.freeze({
  GREETING: 'greeting',
  SHOPPING: 'shopping',
  FOLLOW_UP: 'follow_up',
  OFF_TOPIC: 'off_topic',
});

/** The fixed replies — the model is not asked for these. */
export const TOPIC_REPLIES = Object.freeze({
  [TOPIC.GREETING]:
    'Hi! I can help you shop on Khirana Mart: find products and prices, show today’s deals, check your orders, and explain delivery, refunds and payments. What would you like to know?',
  [TOPIC.OFF_TOPIC]:
    'Sorry, I can only help with shopping on Khirana Mart, and I could not find anything in our catalogue matching that. Try a product name, or ask about deals, your orders, delivery, refunds or payments.',
});

/** A short message in a conversation already under way: "the second one", "athu evlo?". */
const FOLLOW_UP_WORDS = 12;

/**
 * A follow-up points back at what was just shown — "it", "the second one",
 * "athu", "cheaper". Without one of these, a short message is judged on its own
 * words: "write a poem" after an answer is still not a shopping question.
 */
const REFERENCE_WORDS = new Set([
  'it', 'its', 'that', 'this', 'those', 'these', 'them', 'one', 'ones', 'first', 'second', 'third', 'fourth', 'last',
  'next', 'previous', 'above', 'both', 'either', 'other', 'another', 'same', 'cheaper', 'cheapest', 'costlier',
  'bigger', 'smaller', 'better', 'more', 'details', 'detail', 'which', 'difference', 'vs', 'yes', 'yeah', 'yep',
  'athu', 'adhu', 'ithu', 'idhu', 'antha', 'andha', 'intha', 'indha', 'rendu', 'rendavathu', 'moonu', 'mudhal',
  'mudhalla', 'adutha', 'innoru', 'vera', 'ithula', 'athula', 'ethu', 'edhu', 'aama', 'amam',
  'அது', 'இது', 'அந்த', 'இந்த', 'முதல்', 'இரண்டாவது', 'அடுத்த', 'ஆமா',
]);
/** Words of the question looked up in the catalogue. */
const CATALOGUE_WORDS = 6;

/** Every word one of these, and the message is only a greeting. */
const GREETING_WORDS = new Set(
  [
    'hi', 'hii', 'hiii', 'hai', 'hey', 'heyy', 'hello', 'helo', 'hlo', 'yo', 'vanakkam', 'vanakam', 'good', 'morning',
    'afternoon', 'evening', 'night', 'gm', 'gn', 'thanks', 'thank', 'thankyou', 'you', 'u', 'thx', 'tq', 'ty', 'nandri',
    'nanri', 'ok', 'okay', 'okk', 'k', 'kk', 'fine', 'bye', 'see', 'later', 'super', 'nice', 'great', 'cool', 'welcome',
    'da', 'di', 'bro', 'sir', 'madam', 'mam', 'anna', 'akka', 'thambi', 'machi', 'mapla', 'dear', 'all', 'there',
    'வணக்கம்', 'நன்றி', 'சரி',
  ],
);

/**
 * Shopping words, matched at the START of a word ("deliver" finds "delivery",
 * "delivered"). English, then Tamil written in English letters.
 */
const SHOPPING_STEMS = [
  // buying and price
  'order', 'buy', 'bought', 'purchas', 'sell', 'price', 'pricing', 'cost', 'rate', 'rupee',
  'cheap', 'expensive', 'afford', 'budget', 'deal', 'offer', 'discount', 'sale', 'coupon', 'invoice',
  'bill', 'receipt', 'quote', 'quotation',
  // the catalogue
  'product', 'item', 'stock', 'availab', 'catalog', 'categor', 'brand', 'model', 'variant', 'spec', 'feature', 'size',
  'weight', 'capacity', 'dimension', 'material', 'colour', 'color', 'warrant', 'guarantee', 'review', 'rating',
  'quality', 'compar', 'recommend', 'suggest', 'arrival', 'gram', 'litre', 'liter', 'watt', 'volt',
  'machine', 'seller', 'vendor', 'shop', 'store', 'wholesale', 'bulk', 'quantity',
  // orders, delivery, returns, payment
  'cart', 'checkout', 'wishlist', 'deliver', 'ship', 'courier', 'dispatch', 'track', 'pincode', 'refund', 'return',
  'cancel', 'replac', 'exchang', 'damag', 'defect', 'broken', 'missing', 'wrong', 'pay', 'cash',
  'card', 'netbanking', 'account', 'address', 'login', 'password', 'profile', 'policy', 'policies',
  'privacy', 'terms', 'contact', 'support', 'complain', 'khirana', 'kirana',
  // Tamil written in English letters
  'vilai', 'evlo', 'evalo', 'evvalavu', 'evvalo', 'ethana', 'vanga', 'vaanga', 'vangu', 'vaangu', 'kidaik', 'kedaik',
  'kidaiku', 'anupp', 'panam', 'kaasu', 'kasu', 'thiruppi', 'rathu', 'porul', 'saman', 'saamaan', 'offeru',
];

const SHOPPING_PATTERN = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${SHOPPING_STEMS.map(escapeRegex).join('|')})`, 'iu');

/** Short words that only count whole: "cod" is cash on delivery, "code" is not. */
const SHOPPING_WORDS = new Set([
  'rs', 'inr', 'mrp', 'gst', 'kg', 'kgs', 'hp', 'b2b', 'moq', 'qty', 'cod', 'upi', 'emi', 'otp', 'sold',
]);

/** Tamil script has no word boundaries a regex can use; matched anywhere. */
const TAMIL_SHOPPING_PATTERN =
  /விலை|ஆர்டர்|வாங்க|வாங்கு|டெலிவரி|பணம்|காசு|ரத்து|திருப்பி|தள்ளுபடி|ஆஃபர்|பொருள்|கிடைக்கு|சாமான்|ரீஃபண்ட்|கட்டணம்/u;

const ORDER_NUMBER = /\bORD-[A-Z0-9]+-[A-Z0-9]+\b/i;

/** Words that say nothing about what the question is about. */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'you', 'your', 'are', 'was', 'were', 'what', 'whats', 'how', 'who', 'why', 'when', 'where',
  'which', 'with', 'this', 'that', 'these', 'those', 'there', 'here', 'have', 'has', 'had', 'can', 'could', 'will',
  'would', 'should', 'please', 'pls', 'plz', 'tell', 'about', 'give', 'show', 'need', 'want', 'like', 'get', 'any',
  'some', 'all', 'from', 'into', 'than', 'then', 'them', 'they', 'their', 'not', 'yes', 'yeah', 'its', 'it’s', 'just',
  'also', 'very', 'much', 'more', 'most', 'less', 'one', 'two', 'does', 'did', 'doing', 'done', 'make', 'know',
  'enna', 'ena', 'enaku', 'enakku', 'unga', 'ungaluku', 'nama', 'namma', 'iruka', 'irukka', 'irukku', 'iruku', 'irukum',
  'sollu', 'solu', 'sollunga', 'venum', 'vendum', 'pannu', 'panu', 'pannunga', 'athu', 'adhu', 'ithu', 'idhu', 'oru',
  'konjam', 'nalla', 'romba', 'epdi', 'eppadi', 'enga', 'yaar', 'yaaru', 'ethu', 'edhu', 'apram', 'aprm', 'ipo', 'ippo',
]);

const words = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    // \p{M}: Tamil vowel signs are marks, not letters; without them "நன்றி" splits apart.
    .split(/[^\p{L}\p{M}\p{N}’']+/u)
    .map((word) => word.replace(/^['’]+|['’]+$/g, ''))
    .filter(Boolean);

/**
 * What the question is, from its words alone — no database.
 *
 * @param {string} question
 * @param {{ underWay?: boolean }} [conversation]  whether the assistant has already replied in it
 * @returns {string|null}  a TOPIC, or null when only the catalogue can tell
 */
export function topicFromWords(question, { underWay = false } = {}) {
  const text = typeof question === 'string' ? question.trim() : '';
  const all = words(text);
  if (all.length === 0) return TOPIC.GREETING;
  if (all.every((word) => GREETING_WORDS.has(word))) return TOPIC.GREETING;
  if (ORDER_NUMBER.test(text) || text.includes('₹')) return TOPIC.SHOPPING;
  if (all.some((word) => SHOPPING_WORDS.has(word))) return TOPIC.SHOPPING;
  if (SHOPPING_PATTERN.test(text) || TAMIL_SHOPPING_PATTERN.test(text)) return TOPIC.SHOPPING;
  if (underWay && all.length <= FOLLOW_UP_WORDS && all.some((word) => REFERENCE_WORDS.has(word))) {
    return TOPIC.FOLLOW_UP;
  }
  return null;
}

/** The words worth looking up in the catalogue: not filler, at least three letters. */
export function catalogueWords(question) {
  const seen = new Set();
  return words(typeof question === 'string' ? question : '')
    .filter((word) => word.length >= 3 && word.length <= 30 && !STOPWORDS.has(word) && !GREETING_WORDS.has(word))
    .filter((word) => (seen.has(word) ? false : seen.add(word)))
    .slice(0, CATALOGUE_WORDS);
}

/** Does any word name something live in the catalogue — a product, its brand, or a category? */
async function inCatalogue(question) {
  const found = catalogueWords(question);
  if (found.length === 0) return false;

  // At the start of a word of the name: "knead" finds "Dough Kneader", "oil" does not find "Toilet".
  // Plain characters only: the pattern runs in the database, not here.
  const named = new RegExp(`(?:^|[\\s\\-/(,.&+])(?:${found.map(escapeRegex).join('|')})`, 'i');
  const visible = await Promise.all(
    [CHANNELS.B2C, CHANNELS.B2B].map((channel) => productService.buildBuyerVisibilityFilter({ channel })),
  );
  const checks = [
    ...visible.map((filter) => Product.exists({ ...filter, $or: [{ name: named }, { brand: named }] })),
    Category.exists({ isActive: true, name: named }),
  ];
  return (await Promise.all(checks)).some(Boolean);
}

/**
 * What the last message of the conversation is about.
 *
 * @param {{ role: 'user'|'assistant', text: string }[]} messages  already validated; the last is the question
 * @returns {Promise<string>} a TOPIC
 */
export async function topicOf(messages) {
  const question = messages[messages.length - 1]?.text ?? '';
  // Under way: the model has answered something. A fixed reply of ours does not count.
  const fixed = new Set(Object.values(TOPIC_REPLIES));
  const underWay = messages
    .slice(0, -1)
    .some((message) => message.role === 'assistant' && !fixed.has(message.text.trim()));
  const fromWords = topicFromWords(question, { underWay });
  if (fromWords) return fromWords;
  return (await inCatalogue(question)) ? TOPIC.SHOPPING : TOPIC.OFF_TOPIC;
}

export default topicOf;
