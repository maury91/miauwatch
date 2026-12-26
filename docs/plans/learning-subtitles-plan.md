# Learning subtitles

Status: Proposal (2026-12-25). Not started.

A viewer picks a language they understand and one they want to learn. The player then offers
**Learning Italian** as a subtitle track: subtitles in the language they understand, with some
words in the one they are learning. The share grows as they learn.

Examples below are for someone who understands English and is learning Italian.

## Recommendation

Build it, with four changes to the original idea:

1. **Don't start with the 500 most common words.** They are 60–80% of all dialogue, and the
   commonest are words like _di_, _che_ and _non_. Start with about 5% of the words on screen,
   mostly nouns, and add function words much later.
2. **Let N be a result, not a dial.** N is the number of words the viewer has shown they know.
   Seeing a word is weak evidence of that; answering a question about it is strong evidence.
3. **Turn the sentence around at some point.** Past a certain share, replacing words in an English
   sentence gives broken Italian. Switch those lines to real Italian, with help on the unknown words.
4. **Use AI once per title, not once per viewer.** AI prepares a list of replaceable words that
   everyone shares. Ordinary code picks which ones each viewer sees.

## What the research says

Only the captioned-viewing meta-analysis, the "code-switching" subtitle study and the results of the
two mixed-language text papers were read directly. The rest comes from abstracts and search excerpts.

| Finding                                                                                                                                                                                                        | Source                                                                                                                                                             | What it means here                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Mixed-language reading ("diglot weave") taught as many words as computer drills, and learners liked it more                                                                                                    | [Christensen et al. 2007](https://eric.ed.gov/?id=EJ764047)                                                                                                        | The idea is sound; its advantage is that people keep doing it                   |
| Beginners read English texts with some words replaced. Right after, they knew 28% of the nouns, verbs and adjectives when the words were picked to be guessable from context, against 4% when picked at random | [Renduchintala et al. 2019a](https://aclanthology.org/W19-4439/)                                                                                                   | Which words are replaced matters most: pick lines that give the meaning away    |
| A follow-up that also used spelling: beginners translated over 30 of 71 Spanish words right after reading                                                                                                      | [Renduchintala et al. 2019b](https://aclanthology.org/D19-1679/)                                                                                                   | Words that look alike in both languages are good early picks                    |
| Video alone teaches little: about 7% of target words at first, 5% later                                                                                                                                        | [Webb et al. 2023](https://eric.ed.gov/?id=EJ1373102)                                                                                                              | Watching needs a small active step                                              |
| Captions in the language being learned help overall (g = 0.56, 49 studies). By level: 0.28 for beginners, 0.81 for intermediate learners, though that difference wasn't significant (p = .07)                  | [Kurokawa et al. 2025](https://onlinelibrary.wiley.com/doi/full/10.1111/lang.12697)                                                                                | Full captions may be too much for beginners: the gap mixed subtitles could fill |
| With two-language subtitles, people looked longer at the translation than at the new word. Only time on the new word predicted learning                                                                        | [Wang & Pellicer-Sánchez 2022](https://eric.ed.gov/?id=EJ1344519)                                                                                                  | Replace the word; don't always show both                                        |
| Readers given translations of new words knew 45% of them at once and 33% later, against 27% and 20% without                                                                                                    | [Yanagisawa et al. 2020](https://eric.ed.gov/?id=EJ1251024)                                                                                                        | Show the meaning the first few times, then on request                           |
| Captions with only key words, plus their meaning, did best on recognising forms and recalling meaning                                                                                                          | [Montero Perez et al. 2018](https://www.researchgate.net/publication/319861150_Vocabulary_learning_through_viewing_video_the_effect_of_two_enhancement_techniques) | A few highlighted words can be enough                                           |
| Meeting a word more often helps moderately (r = .34), perhaps levelling off near 20 times                                                                                                                      | [Uchihara et al. 2019](https://eric.ed.gov/?id=EJ1224114)                                                                                                          | Repeat words on purpose; exposure alone doesn't prove learning                  |
| Related episodes use fewer different words than unrelated ones                                                                                                                                                 | [Rodgers & Webb](https://www.academia.edu/1237715/Narrow_Viewing_The_Vocabulary_in_Related_Television_Programs)                                                    | Series suit this best; carry words from episode to episode                      |
| About 3,000 word families cover 95% of film and TV dialogue                                                                                                                                                    | [Webb & Rodgers 2009](https://www.researchgate.net/publication/249237874_The_Lexical_Coverage_of_Movies)                                                           | A realistic finish line for moving to ordinary captions                         |

**The gap:** the mixed-language text studies are the closest evidence, but they used reading at the
reader's own pace, short texts and a quiz straight afterwards. No study turned up that tests this in
subtitles, which disappear, or that checks days later. One paper about
["code-switching" subtitles](https://jltr.academypublication.com/index.php/jltr/article/download/6832/5569/20221)
actually used Tamil films with full English subtitles, with 40 people. So the feature should measure
whether it works (see [Does it work?](#does-it-work)).

**On AI:** meta-analyses of AI in language learning report gains
([g = 0.66 for vocabulary](https://bera-journals.onlinelibrary.wiley.com/doi/10.1002/rev3.70252)),
mostly from tools people actively practise with. They don't show that AI-made subtitles teach.
AI's job here is translating in context and matching words between the two languages.

**Existing products:** [LingoBinge](https://lingobinge.com/how-it-works) does this inside subtitles: a
free Chrome extension for Netflix and YouTube on a computer, where the viewer sets how many words are
swapped and saved words come back for review. So far it teaches only Indonesian to English speakers.
Language Reactor, Lingopie and Trancy offer two full lines or click-to-translate. Toucan and
LingoBlend replace words on web pages.

## Why not the 500 most common words

Share of dialogue covered by the most common word forms, calculated from the 50,000-word
[OpenSubtitles 2018 lists](https://github.com/hermitdave/FrequencyWords). Rarer words are missing
from those lists, so the true shares are slightly lower.

| Most common forms | Italian | Lithuanian | Spanish | English |
| ----------------: | ------: | ---------: | ------: | ------: |
|                25 |     30% |        24% |     35% |     35% |
|               100 |     48% |        41% |     52% |     59% |
|               500 |     69% |        59% |     70% |     78% |
|             1,000 |     76% |        66% |     77% |     84% |
|             3,000 |     86% |        76% |     86% |     91% |

With N = 500, a beginner's first film would be about 70% Italian. The commonest words are also the
worst ones to swap singly: _di_, _ci_ and _gli_ have no fixed English equivalent, and Italian and
Lithuanian often drop pronouns. Beginners in the 2019 studies did guess and remember function words
well, but those texts kept English word order and used one-for-one replacements, which isn't real Italian.

Frequency still matters. It should rank the **content** words, not decide everything.

## How it works for the viewer

### Stages

| Stage                        | What a line looks like                                   | Target share                       |
| ---------------------------- | -------------------------------------------------------- | ---------------------------------- |
| 1. Single words              | I left the **chiave** at your place.                     | about 5%, one word every few lines |
| 2. More words, short phrases | I left the **chiave** **a casa tua**.                    | 10–30%                             |
| 3. Turned around             | **Ho lasciato la chiave a casa tua.** (_lasciato_: left) | whole lines                        |
| 4. Ordinary captions         | Ho lasciato la chiave a casa tua.                        | 100%, meanings on request          |

Stages apply **line by line**. A line turns around when the viewer knows nearly all its words, so
simple lines ("Dove sei?") become Italian early and hard ones stay in English. There is no sudden jump.
Grammar is first seen in real sentences, never in English word order.

### Rules for a line

- At most one word the viewer doesn't know yet, in a line that gives its meaning away.
- No new word in lines that are already fast to read. Switching language slows reading.
- The form that fits the sentence (_chiavi_ for "keys"), counted as the same word (_chiave_).
- Never names, wordplay, or a line where the word carries the plot and the picture doesn't help.
- New words are marked by colour and italics. Known ones look normal.
- The first three times, the meaning follows the word: **chiave** (key). After that it is on request.

### Choosing words

Keep about 10 words active at a time. Prefer words that are common in the language, **come up
several times in this film or series**, name something concrete, and are due for another look.
Avoid introducing lookalikes or near-synonyms together.

### Knowing what was learned

| Signal                      | Counts as                                 |
| --------------------------- | ----------------------------------------- |
| Word shown while playing    | Weak: it was seen                         |
| Viewer asks for the meaning | Not known yet; show it sooner             |
| Right answer in the recap   | Strong: wait longer before the next check |
| Viewer says "I know this"   | Known                                     |
| Wrong answer                | Back to active                            |

- **Show meaning:** one button repeats the last line fully in the understood language. It must work
  with a TV remote and shouldn't need the player menu.
- **Recap:** up to five words after an episode or film, each with its line. Always skippable, and it
  never delays the next episode's countdown.
- **No streaks or penalties.** It is still film night.

### Audio

| Audio                      | Effect                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------ |
| The language being learned | Best: the viewer hears the words they read. Prefer words actually spoken             |
| The understood language    | Good for beginners: the meaning is heard and the new word is read                    |
| A third language           | Works, but no pronunciation. Offer a recording or synthetic voice in the recap later |

Suggest a matching audio track when there is one; don't switch without asking.

### Settings

In Preferences → Languages:

- **I understand** (defaults to the subtitle language) and **I'm learning** (off by default)
- **Level:** new to it, know some, or comfortable. "Comfortable" is where assuming the first 500 or
  more words makes sense. A short word check can replace this guess later.
- **Pace:** relaxed, normal or intensive. It changes the number of active words and the share on screen.

## How it fits the code

Already there: [AI translation](../../backend/src/services/subtitles/ai-subtitles.service.ts) in
two-minute stretches with a disk cache shared by all viewers, a monthly spending limit, and
[per-profile language preferences](../../backend/src/types/language-preferences.types.ts).

```
English track ──► translation (exists) ──► word matching (new, AI) ──► stored for everyone
                                                                            │
                                    viewer's words ──► mixer (new, no AI) ◄─┘ ──► player
```

**Word matching.** For each line, AI returns up to about four replaceable words or phrases: the
exact English text, the exact Italian text, dictionary form, type, and whether it can be replaced
alone. Code then drops anything that isn't found word for word in both lines. A bad match costs one
missed word, never a wrong subtitle on screen from invented text. A match can still be wrong in
meaning, which needs human spot checks.

**Mixer.** Plain code, so it is testable, instant and free. A viewer learning new words never
triggers another AI request.

**Language pairs.** Translation today goes only from English, into 35 European languages including
French and German. The first version stays with Italian and Lithuanian:

| Understands         | Learns                   |                                                      |
| ------------------- | ------------------------ | ---------------------------------------------------- |
| English             | Italian, Lithuanian      | First version                                        |
| Italian, Lithuanian | English                  | First version: same two texts, other way round       |
| Italian             | Lithuanian (and reverse) | Later: needs both translations matched to each other |

**Two subtitle files.** Better wording, since both are human-made, but harder: they split lines
differently and paraphrase. Start with the AI translation, whose lines always match. Add file pairs
later, using a pair only where the timing and meaning agree and AI elsewhere.

**Changes needed**

- `LanguagePreferences`: add `learning`. It is stored as JSON with defaults filled in, so existing
  profiles need no data migration.
- Two new tables for each viewer's words, see [Word database](#word-database). Needs a schema migration.
- `OpenRouterClient`: its answer format allows one text per line; word matching needs a list.
- `SubtitleCaption`: takes plain text today; it needs marked words. Styled ASS subtitles are out of
  scope, so learning tracks always use plain captions.
- Scheduling: start with simple growing intervals. [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs)
  (MIT) is the upgrade once there are recap answers to feed it. It asks for Node 24, so check it on Bun.
- Word lists are CC BY-SA 4.0: credit them and keep the licence with the data.

**Cost.** One more AI request per two-minute stretch. A rough ceiling for a two-hour film is
$0.10–0.20 on top of the translation, assuming about 2,000 output tokens per stretch at the highest
price the server accepts. Measure this in phase 0. It is paid once per film and language.

**Privacy.** AI providers receive the same text as for translation. Each viewer's word list stays
on the server and is never sent.

### Word database

Kept in the backend database, per profile and language, so progress follows the viewer across titles
and devices. The words found in each title are separate: they are shared and stay in the AI cache.

**`learning_word`**: one row per word or phrase a viewer has started. No row means not started.

| Field                                 | Purpose                                                               |
| ------------------------------------- | --------------------------------------------------------------------- |
| user, language, dictionary form, type | Identify the word; unique together. _chiavi_ and _chiave_ share a row |
| status                                | `learning`, `known`, `held_back` or `ignored`                         |
| known because                         | Recap answers, or the viewer said so                                  |
| times shown, days shown, last shown   | Weak evidence: decides colour and how soon to repeat                  |
| help requests, last request           | Evidence the word isn't known yet                                     |
| next check                            | When to show or ask again                                             |
| started                               | When it was introduced or held back                                   |

**`learning_answer`**: one row per recap answer, with the word, right or wrong, the title and the time.
Never overwritten: a better scheduler can be run on the history later, and the held-back comparison
needs it.

| From        | To                        | When                                                         |
| ----------- | ------------------------- | ------------------------------------------------------------ |
| (no row)    | `learning` or `held_back` | The mixer introduces it, or holds it back for the comparison |
| `learning`  | `known`                   | Right answers on different days, or "I know this"            |
| `known`     | `learning`                | Wrong answer or a help request                               |
| `held_back` | `learning`                | After its comparison question                                |
| any         | `ignored`                 | The viewer doesn't want this word                            |

- **N** is the number of `known` rows. Words assumed from the chosen level are kept as one number on
  the profile, not as hundreds of rows, and are never counted as learned.
- Showings are counters, not a log. The player reports them in batches, once per line per viewing, so
  seeking back doesn't inflate them.
- Code tidies the dictionary form before saving (case, article), so _la chiave_ and _chiave_ don't
  become two words.
- Rows are deleted with the profile and never sent to an AI provider.

## Phases

| Phase            | Build                                                                                                 | Move on when                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 0. Try it        | A script that makes stage 1 and 2 subtitles for one episode, at 5%, 15% and 30%                       | It is pleasant to watch, and at least 95% of 200 checked words are right |
| 1. First version | Preference, menu entry, word matching, mixer with stage 1, word database, Show meaning, "I know this" | People keep it on after three episodes                                   |
| 2. Learning loop | Recap, intervals, words chosen by recurrence across a series                                          | Recap words beat the held-back ones                                      |
| 3. Growth        | Phrases, turned-around lines, ordinary captions                                                       |                                                                          |
| 4. Reach         | File pairs, more languages, pronunciation, Anki export                                                |                                                                          |

Phase 0 decides the most: whether mixed lines are fun or tiring can't be settled by reading studies.

## Does it work?

For each viewer, hold back a random third of the words that would have been introduced. A week
later, put both kinds in the recap. If shown words aren't remembered clearly better than held-back
ones, the feature is decoration and the design must change. This works with very few viewers,
because each is compared with themselves.

Also watch how often people turn the track off mid-film and how often they ask for a meaning. Many
requests mean the share is too high; lower it automatically.

## Risks

| Risk                                 | Answer                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| Tiring to read                       | Low starting share, skip fast lines, lower the share when help is requested often |
| Teaches a wrong word                 | Exact-text checks, spot checks, a "wrong word" report that hides it for everyone  |
| Lithuanian endings confuse beginners | Show the form that fits, with the dictionary form in the recap                    |
| Viewer skips the new words           | Recap answers, not exposure, decide what counts as known                          |

The specific numbers (5%, 10 active words, three glosses, five recap questions) are starting
guesses, not research results. Keep them in one place and tune them.

## Open decisions

1. Which pair to try first. Suggested: English → Italian, because a wrong word is easiest to spot.
2. Whether the recap belongs in the first version. Suggested: phase 2. Until then N grows only when the
   viewer says "I know this", so phase 1 needs that action. Seeing a word never raises N; a help
   request can lower it.
