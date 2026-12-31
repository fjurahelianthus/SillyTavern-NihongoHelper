# Reader data

The JSON files here are derived dictionary data. Source credits and terms apply
independently of the code license.

- JMdict and JMnedict © Electronic Dictionary Research and Development Group
  ([EDRDG licence and acknowledgement](https://www.edrdg.org/edrdg/licence.html)).
  Source archives from [scriptin/jmdict-simplified 3.6.2+20261228215504](https://github.com/scriptin/jmdict-simplified/releases/tag/3.6.2%2B20261228215504).
- Jitendex © Stephen Kraus 2023–2026, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  [Unofficial Chinese translation by greyindex](https://github.com/greyindex/jitendex-yomitan-zh/releases/tag/v2026.08.11-zh.4).
  The Chinese glosses were machine translated and reviewed by models. They may contain errors.
  This adaptation retains short glosses under CC BY-SA 4.0, converts them to
  traditional characters with OpenCC, and includes selected wording corrections.
  No example sentences, images or audio are extracted.

Download the following assets from the two releases and rename them in a scratch directory.

| Asset | Local name |
| --- | --- |
| jmdict-eng-3.6.2+20261228215504.json.zip | words.zip |
| jmnedict-all-3.6.2+20261228215504.json.zip | names.zip |
| jitendex-yomitan-zh-full-review-dedup-20260927.zip | zh.zip |

With Python 3.12 and opencc 1.4.2 installed, run
`python -X utf8 /path/to/scripts/build-reader.py` from the scratch directory.
The extension ships the results and does not require Python at runtime.

The initial reading index contains kanji spellings and selected unambiguous
surnames and place names (prefixed with @ in the value). The 128 numbered
files are loaded on demand by the sum of the spelling’s Unicode code points
modulo 128. They group readings by spelling and abbreviate name types.
English glosses fill gaps in Chinese coverage or reading-specific senses.
