import { ConvexError } from 'convex/values'

// Unambiguous slurs, sexual-violence terms and direct threats. Deliberately
// short: whole-word matching keeps real places and names (Scunthorpe, Cockburn
// Street, Dick Bruna) working. Slurs that are also common names or words (Kike,
// Spic Macay, a chink in the wall) are listed only in unambiguous forms. Reports and blocks cover everything subtler.
const blockedWords = [
  'nigger', 'niggers', 'nigga', 'faggot', 'faggots', 'kikes', 'chinks', 'gook', 'gooks',
  'wetback', 'wetbacks', 'spics', 'tranny', 'trannies', 'raghead', 'ragheads', 'towelhead', 'pakis',
  'cunt', 'cunts', 'motherfucker', 'motherfuckers', 'cocksucker', 'whore', 'whores', 'slut', 'sluts',
  'rapist', 'childporn', 'pedophile', 'paedophile', 'blowjob', 'cumshot', 'gangbang',
]
const blockedPhrases = [
  'kill yourself', 'i will kill you', 'ill kill you', 'going to kill you', 'i will rape', 'rape you',
  'child porn', 'child pornography', 'gas the jews', 'heil hitler', 'white power', 'hope you die',
]
const lookalikes: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' }

function normalized(value: string, foldLookalikes: boolean) {
  let text = value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/['’]/g, '')
  if (foldLookalikes) text = text.replace(/[013457@$!]/g, character => lookalikes[character] ?? character)
  return ` ${text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
}

export function containsBlockedContent(value: string, extraTerms = process.env.CONTENT_FILTER_EXTRA_TERMS) {
  const extra = (extraTerms ?? '').split(',').map(term => normalized(term, false).trim()).filter(Boolean)
  return [normalized(value, false), normalized(value, true)].some(text =>
    [...blockedWords, ...blockedPhrases, ...extra].some(term => text.includes(` ${term} `)))
}

/** Reject content other people would see. The message never repeats the text. */
export function requireAcceptableContent(...values: Array<string | undefined>) {
  if (values.some(value => value && containsBlockedContent(value))) {
    throw new ConvexError('Some of this text isn’t allowed on Vazhi. Please reword it and try again.')
  }
}
