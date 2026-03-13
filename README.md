# ✏️ Anti-Slop — SillyTavern Extension

Automatically detects and rewrites AI writing clichés ("slop") in character responses using embedding similarity and an LLM rewrite engine.

---

## Installation

1. Copy the `anti-slop` folder to:
   ```
   SillyTavern/public/scripts/extensions/third-party/anti-slop/
   ```
2. Restart SillyTavern (or reload the page).
3. Open **Extensions → Anti-Slop ✏️** and enable the extension.

---

## How It Works

### Pipeline

```
Character response received
        ↓
  Split into sentences
        ↓
  For each sentence:
    ├─ Fast mode  → string-match against ~470 cliché phrases
    └─ Semantic   → compute embedding → cosine similarity vs slop database
        ↓ (if slop detected)
  Rewrite (LLM) | Delete | Flag
        ↓
  Reassemble cleaned text
  Save chat + add ✏️ badge
```

### Detection Modes

| Mode | How it works | Speed |
|------|-------------|-------|
| **Fast** | Exact substring match against ~470 known phrases | Instant |
| **Semantic** | Embedding cosine similarity vs phrase + cluster centroids | Requires embedding API |
| **Both** *(recommended)* | Fast first; semantic only if fast misses | Best coverage |

### Semantic Threshold

The slider controls how similar a sentence must be to a cliché before it's flagged.
- **0.80–0.85** — catches close paraphrases (recommended)
- **0.75** — more aggressive, may flag non-clichés
- **0.90+** — conservative, only very direct matches

---

## API Configuration

### Embedding API (for Semantic mode)

**Ollama (local):**
- URL: `http://localhost:11434/api/embeddings`
- Model: `nomic-embed-text` (fast, good quality)

**OpenAI-compatible:**
- URL: `https://api.openai.com/v1/embeddings`
- Model: `text-embedding-3-small`
- API Key: your key

### Rewrite API

**Ollama:**
- URL: `http://localhost:11434/api/chat`
- Model: `mistral`, `llama3`, `phi3`, etc.

**OpenAI-compatible:**
- URL: `https://api.openai.com/v1/chat/completions`
- Model: `gpt-4o-mini`, `gpt-4o`, etc.

> **Tip:** You can also point the Rewrite API at SillyTavern's own API endpoint if you want to reuse the same model that's generating responses.

---

## Pre-computing Embeddings

Semantic detection requires embeddings for all ~470 cliché phrases. Click **🧮 Pre-compute Embeddings** in settings — this makes ~470 API calls (takes ~30–60s with a local model). Results are cached in `localStorage` so you only need to do this once per model change.

---

## Slop Database

474 cliché phrases across 32 semantic clusters:

- Eyes & Gaze · Breath & Lungs · Heart & Chest · Stomach & Gut
- Hands & Touch · Heat/Cold/Shivers · Lips & Mouth · Voice & Sound
- Full-Body Reactions · Inner Thoughts · Anger & Tension · Sadness & Pain
- Joy & Love · Desire & Attraction · Movement & Posture · Atmosphere
- Dialogue Tags · Nervousness · Surprise · Restraint · Body Language
- Romantic Clichés · Exposition Dumps · Internal Conflict · Overused Metaphors
- Backstory/Trauma · Power Dynamics · Scene Transitions · Filler Phrases
- Dramatic Turns · Self-Reflection · Melodrama

---

## The ✏️ Badge

Messages that were modified by Anti-Slop show a small ✏️ icon next to the character name. Hover over it to see how many sentences were rewritten. The modification is saved to the chat file so the badge persists on reload.

---

## Settings Reference

| Setting | Default | Description |
|---------|---------|-------------|
| Enabled | Off | Master switch |
| Detection Mode | Both | fast / semantic / both |
| Similarity Threshold | 0.82 | Minimum cosine similarity to flag |
| Action | Rewrite | rewrite / delete / flag |
| Show Icon | On | ✏️ badge on modified messages |
| Debug Mode | Off | Verbose console logging |

---

## Notes

- Processing is **async** and happens after the message renders. There may be a brief moment where the original text is visible.
- The extension only processes **character messages** — user messages are never touched.
- Once processed, a message is marked so it won't be re-processed on page reload.
- Changing the embedding model clears the cache automatically.
