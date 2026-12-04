// Word lists for the word games. All words come from the public domain ENABLE word list:
// answers5 and common are its everyday words (no plurals, past tenses or rude words), allowed5 is
// every five-letter word, used to accept Wordle guesses.
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';

const load = (name) => readFileSync(new URL(`./words/${name}.txt`, import.meta.url), 'utf8').split('\n').filter(Boolean);

export const ANSWERS5 = load('answers5');
export const ALLOWED5 = new Set(load('allowed5'));
export const COMMON = load('common'); // 5 to 8 letters

export const randomWord = (list = COMMON, minLength = 0, maxLength = Infinity) => {
  const pool = list.filter((w) => w.length >= minLength && w.length <= maxLength);
  return pool[randomInt(pool.length)];
};
