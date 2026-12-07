// "How to help at home": a few plain, everyday ideas per classroom area for children of about 2 to 6, written for
// parents. Pure and read-only. No products to buy, nothing medical, no screens; generic household things only.
//   homeTips(area)          the tips of an area ([] for an unknown area)
//   homeTip(area, seed)     one tip, chosen from the seed (an observation id) so a page shows the same tip on every load; null if no area

const TIPS = {
  practicalLife: [
    'Let your child pour water from a small jug into a cup at the table, with a cloth nearby for drips.',
    'Ask your child to fold napkins or small towels and set them out for the family meal.',
    'Give a small job of their own, such as watering a plant or wiping the table after eating.',
    'Keep a low hook and a low shelf so your child can hang up a bag and fetch their own shoes.',
    'Let your child help with easy kitchen tasks, like washing fruit or spooning rice into a bowl.',
  ],
  sensorial: [
    'Go on a sound walk at home or in the garden and take turns naming what you can hear.',
    'Collect a few leaves or stones and sort them by size, from smallest to biggest.',
    'Put two or three household things with different textures in a cloth bag and let your child guess by touch.',
    'Play a smell game with safe kitchen items such as a slice of orange or a pinch of a spice, eyes closed.',
    'Line up spoons or bowls from small to large and talk about which is longer, heavier or lighter.',
  ],
  language: [
    'Read a picture book together every day and let your child turn the pages and tell you what they see.',
    'Play "I spy" with the first sound of an object, for example "something that starts with mmm".',
    'Talk about the day at bedtime and ask your child to tell you three things that happened.',
    'Sing familiar songs and rhymes together and pause so your child can finish the line.',
    'Let your child "write" a shopping list or a note to a relative with drawings and any letters they know.',
  ],
  math: [
    'Count steps, stairs or spoons out loud as you go about the day.',
    'Ask your child to bring you three apples or four spoons, then check the number together.',
    'Share a snack into equal piles between family members and talk about "one each".',
    'Sort the laundry or the cutlery drawer by kind and count how many are in each group.',
    'Notice numbers around you, on doors, clocks and buses, and read them aloud together.',
  ],
  culture: [
    'Plant a few seeds in a pot and let your child water it and watch what changes each week.',
    'Look at a world map or a globe and find where grandparents or relatives live.',
    'Talk about the weather and the season each morning and what it means for what you wear or eat.',
    'Sort things in the home into what is alive and what is not, or what floats and what sinks in a basin.',
    'Share a family story, a festival or a recipe from your own home and let your child ask questions.',
  ],
};

export const HOME_TIP_AREAS = Object.keys(TIPS);

export function homeTips(area) {
  return Object.hasOwn(TIPS, area) ? [...TIPS[area]] : [];
}

/** A small deterministic string hash (djb2), so the same seed always picks the same tip. */
function hash(s) {
  let h = 5381;
  for (const ch of String(s ?? '')) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  return h;
}

export function homeTip(area, seed) {
  const list = homeTips(area);
  return list.length ? list[hash(seed) % list.length] : null;
}
