/**
 * Anti-Slop Extension for SillyTavern
 * Version 1.0.0
 *
 * Detects and removes AI writing clichés ("slop") from character responses
 * using fast string matching and/or semantic embedding similarity, then
 * rewrites offending sentences via a configurable LLM API.
 *
 * Installation:
 *   Copy this folder to:
 *   SillyTavern/public/scripts/extensions/third-party/anti-slop/
 */

import { extension_settings, getContext, saveSettingsDebounced } from "../../../extensions.js";
import { eventSource, event_types } from "../../../../script.js";

// ─── Constants ────────────────────────────────────────────────────────────────

const EXT_NAME = "anti-slop";

const DEFAULT_SETTINGS = {
    enabled: false,
    similarity_threshold: 0.82,
    action: "rewrite",           // "rewrite" | "delete" | "flag"
    detection_mode: "both",      // "fast" | "semantic" | "both"
    show_icon: true,
    debug_mode: false,

    // Embedding API
    embed_api_type: "ollama",    // "ollama" | "openai"
    embed_api_url:  "http://localhost:11434/api/embeddings",
    embed_api_key:  "",
    embed_model:    "nomic-embed-text",

    // Rewrite API
    rewrite_api_type: "ollama",  // "ollama" | "openai"
    rewrite_api_url:  "http://localhost:11434/api/chat",
    rewrite_api_key:  "",
    rewrite_model:    "mistral",

    rewrite_prompt: `Rewrite the following sentence to remove its clichéd quality while preserving the meaning and character voice. Return only the rewritten sentence — no explanations, no quotes, no preamble.

Clichéd sentence: {sentence}

Context (surrounding text): {context}

Matched cliché pattern: {phrase}`,
};

// ─── Slop Database ────────────────────────────────────────────────────────────
// Grouped by semantic cluster so centroids can be computed per-cluster.

const SLOP_CLUSTERS = {
    eyes_gaze: {
        label: "Eyes & Gaze",
        phrases: [
            "eyes widened", "eyes narrowed", "eyes darted", "eyes softened",
            "eyes glistened", "eyes sparkled", "eyes flickered", "eyes searched his face",
            "eyes locked", "eyes met", "eyes never leaving his", "eyes filled with tears",
            "eyes burned with intensity", "eyes traced her silhouette", "eyes betrayed her emotions",
            "orbs instead of eyes", "pools of darkness", "gaze pierced through him",
            "gaze lingered", "gaze dropped to her lips", "gaze smoldered", "held her gaze",
            "couldn't tear his gaze away", "looked away first", "peered through her lashes",
        ],
    },
    breath: {
        label: "Breath & Lungs",
        phrases: [
            "breath hitched", "breath caught in her throat", "breath came in ragged gasps",
            "sharp intake of breath", "held her breath", "forgot to breathe",
            "exhaled slowly", "breathed him in", "lungs burned", "breathless",
            "sucked in a breath", "let out a shaky breath", "breath fanned across her neck",
            "air left his lungs", "couldn't breathe",
        ],
    },
    heart_chest: {
        label: "Heart & Chest",
        phrases: [
            "heart skipped a beat", "heart hammered", "heart raced", "heart stuttered",
            "heart clenched", "heart ached", "heart sank", "heart leapt", "heart shattered",
            "heart swelled", "heart pounded against her ribs", "heart stopped",
            "chest tightened", "chest heaved", "something stirred in his chest",
            "warmth bloomed in her chest", "hollow feeling in his chest",
            "ache settled in her chest", "pulse quickened", "pulse thundered in her ears",
        ],
    },
    stomach_gut: {
        label: "Stomach & Gut",
        phrases: [
            "stomach flipped", "stomach dropped", "stomach churned",
            "butterflies in her stomach", "knot formed in his stomach", "gut twisted",
            "warmth pooled in her belly", "heat coiled low in her stomach",
            "stomach knotted", "nausea rolled through her",
        ],
    },
    hands_touch: {
        label: "Hands & Touch",
        phrases: [
            "white knuckles", "hands trembled", "hands balled into fists",
            "fingers itched to touch", "fingers traced", "fingers curled",
            "reached out instinctively", "hand found her waist", "brushed her knuckles",
            "grip tightened", "palm burned where he touched", "electric shock at his touch",
            "skin tingled", "touch sent shivers through her", "couldn't help but reach out",
            "hands stilled", "knotted his fingers", "dragged his thumb across her cheek",
            "splayed hand on his chest", "pressed her palm flat",
        ],
    },
    heat_cold: {
        label: "Heat, Cold & Shivers",
        phrases: [
            "a shiver ran down her spine", "shiver rippled through him",
            "warmth spread through her", "heat crept up her neck", "cheeks flushed",
            "face burned", "blood ran cold", "went cold all over",
            "sent a chill down her spine", "goosebumps rose on her skin",
            "skin prickled", "heat pooled", "burning sensation", "ice in his veins",
            "hot and cold at the same time",
        ],
    },
    lips_mouth: {
        label: "Lips & Mouth",
        phrases: [
            "bit her lip", "lips parted", "lips curved into a smile",
            "lips pressed into a thin line", "jaw tightened", "jaw clenched", "jaw dropped",
            "swallowed hard", "tongue darted out", "words died on her lips",
            "words stuck in her throat", "voice caught", "voice broke",
            "voice dropped to a whisper", "dry mouth", "licked her lips unconsciously",
            "pressed lips together", "lips ghosted over her skin",
            "smile didn't reach his eyes", "smirk tugged at the corner of his mouth",
        ],
    },
    voice_sound: {
        label: "Voice & Sound",
        phrases: [
            "low husky voice", "voice like velvet", "barely above a whisper",
            "voice thick with emotion", "voice laced with something dark",
            "breathed her name", "name on his lips", "said nothing for a long moment",
            "silence stretched between them", "deafening silence", "words hung in the air",
            "the only sound was her heartbeat", "couldn't find the words",
            "words failed him", "a sound escaped her half laugh half sob",
        ],
    },
    body_reactions: {
        label: "Full-Body Physical Reactions",
        phrases: [
            "melted into his embrace", "tensed", "froze", "stiffened",
            "sagged with relief", "knees went weak", "legs threatened to give out",
            "rooted to the spot", "stumbled back a step", "involuntary step forward",
            "body betrayed her", "moved on instinct", "every nerve on fire",
            "every muscle tensed", "body hummed with awareness",
            "electricity crackled between them", "tension hung in the air",
            "something shifted between them", "the air left the room",
            "world narrowed to just him",
        ],
    },
    inner_thoughts: {
        label: "Inner Thoughts & Feelings",
        phrases: [
            "unbidden thought", "traitorous thoughts", "tried not to think about",
            "couldn't stop thinking about", "mind raced", "mind went blank",
            "thoughts scattered", "pushed the thought away", "something she couldn't name",
            "emotion she refused to acknowledge", "unspoken words between them",
            "words she'd never say aloud", "the realization hit her like a wave",
            "it dawned on her", "suddenly very aware of", "hyper-aware of his presence",
            "all too aware", "couldn't shake the feeling", "something nagged at her",
            "a voice in the back of her head",
        ],
    },
    anger_tension: {
        label: "Anger & Tension",
        phrases: [
            "something snapped inside him", "fury rose within her",
            "kept his voice carefully neutral", "bit back a retort", "bit back anger",
            "reined in his temper", "jaw worked silently", "nostrils flared",
            "knuckles whitened around", "dangerous calm", "deceptively quiet voice",
            "controlled fury", "barely contained rage", "eyes flashed dangerously",
            "cold hard look",
        ],
    },
    sadness_pain: {
        label: "Sadness & Pain",
        phrases: [
            "something broke inside her", "throat tightened", "blinked back tears",
            "willed herself not to cry", "tears burned behind her eyes",
            "a single tear escaped", "pain lanced through her", "rawness in his chest",
            "hollow ache", "weight pressed down on her", "grief crashed over her",
            "unexpected wave of sadness", "lump in her throat", "numb",
            "the smile that didn't quite reach her eyes",
        ],
    },
    joy_love: {
        label: "Joy & Love (Romantic)",
        phrases: [
            "warmth she hadn't expected", "something she'd never felt before",
            "world felt different somehow", "couldn't stop smiling",
            "butterflies she refused to name", "annoying way he made her smile",
            "infuriating smile", "hated how much she liked it", "hated how right it felt",
            "tried to ignore the flutter", "the way he looked at her",
            "as if she were the only person in the room",
            "looked at her like she hung the stars",
            "couldn't look away from her", "found himself watching her",
        ],
    },
    desire_attraction: {
        label: "Desire & Attraction",
        phrases: [
            "something darkened in his eyes", "predatory gaze", "dangerous look",
            "awareness sparked between them", "tension coiled between them",
            "charged silence", "thick with tension", "the space between them felt electric",
            "pulled toward him like gravity", "couldn't keep his distance",
            "dangerously close", "too close not close enough", "leaned in without meaning to",
            "intoxicating", "whatever this was between them",
        ],
    },
    movement_posture: {
        label: "Movement & Posture",
        phrases: [
            "leaned against the doorframe", "arms crossed over his chest",
            "ran a hand through his hair", "raked fingers through hair", "turned away",
            "spun on her heel", "stalked across the room", "prowled",
            "slumped into the chair", "straightened to full height", "towered over her",
            "tilted his head", "cocked her head to the side", "looked over her shoulder",
            "paused mid-step", "hesitated in the doorway", "lingered",
            "made no move to leave", "stepped into his space",
            "closed the distance between them",
        ],
    },
    atmosphere: {
        label: "Setting & Atmosphere",
        phrases: [
            "moonlight spilled through the window", "shadows danced on the walls",
            "the room felt smaller somehow", "silence settled over them",
            "time seemed to slow", "world outside ceased to exist",
            "nothing else mattered", "the universe narrowed",
            "golden light filtered through", "air thick with anticipation",
            "something in the atmosphere shifted", "heavy with unspoken things",
            "fragile moment", "moment stretched on forever",
            "as if the world held its breath",
        ],
    },
    dialogue_tags: {
        label: "Dialogue Tags (Overused)",
        phrases: [
            "he breathed", "she whispered breathlessly", "he growled",
            "he murmured against her hair", "she managed", "he gritted out",
            "she choked out", "he said voice rough", "she finally said",
            "the words came out wrong", "didn't mean for it to sound like that",
            "came out barely a whisper", "couldn't keep the bitterness out of her voice",
            "more to himself than to her",
        ],
    },
    nervousness: {
        label: "Nervousness & Anxiety",
        phrases: [
            "fidgeted", "couldn't sit still", "picked at the hem of her sleeve",
            "wrung her hands", "tapped her fingers", "shifted her weight",
            "cleared his throat", "let out a nervous laugh", "rubbed the back of his neck",
            "tugged at his collar", "second-guessed herself", "what if she was wrong",
            "stomach full of dread", "panic rising in her throat", "fought the urge to flee",
        ],
    },
    surprise_realization: {
        label: "Surprise & Realization",
        phrases: [
            "blinked in surprise", "hadn't expected that",
            "caught off guard", "thrown off balance", "disarmed",
            "words knocked the air from her", "stared at him for a long moment",
            "opened her mouth then closed it", "didn't know what to say",
            "left her speechless", "something flickered in his expression",
            "something unreadable crossed his face", "mask slipped for just a moment",
        ],
    },
    restraint: {
        label: "Restraint & Self-Control",
        phrases: [
            "pressed her lips together", "forced herself to look away",
            "forced a neutral expression", "schooled her features",
            "kept her voice even", "kept her face carefully blank", "steeled herself",
            "braced for impact", "refused to let him see",
            "wouldn't give him the satisfaction", "fought the smile",
            "bit the inside of her cheek", "dug her nails into her palm",
            "counted to three", "reminded herself to breathe",
        ],
    },
    body_language: {
        label: "Miscellaneous Body Language",
        phrases: [
            "tilted her chin up", "met his eyes squarely", "refused to back down",
            "broke eye contact first", "studied the floor",
            "stared at a point past his shoulder", "wrapped her arms around herself",
            "hugged herself", "pressed her back against the wall",
            "put some distance between them", "took an involuntary step back",
            "didn't realize how close they'd gotten", "aware of every point of contact",
            "suddenly cold where he'd touched her", "could still feel his hands on her",
        ],
    },
    romantic_cliches: {
        label: "Romantic Clichés",
        phrases: [
            "the way he said her name", "said her name like a prayer",
            "said her name like a curse", "knew this was a mistake",
            "couldn't bring herself to stop", "leaned into his touch despite herself",
            "hated that she wanted this", "this changes everything",
            "there's no going back", "the moment before everything changed",
            "first time she'd really looked at him", "saw him differently now",
            "something had shifted", "the line they'd never crossed",
            "pretending this was nothing",
        ],
    },
    exposition: {
        label: "Exposition Dump",
        phrases: [
            "she had always known", "he had spent years", "she remembered the first time",
            "it felt like a lifetime ago", "things had been different once",
            "she hadn't always been like this", "the memory surfaced unbidden",
            "flashed through her mind", "echoed in his ears", "haunted her still",
        ],
    },
    internal_conflict: {
        label: "Internal Conflict",
        phrases: [
            "part of her wanted to", "another part of her",
            "the rational part of her brain", "the traitorous part of her",
            "her head said one thing her heart another", "knew better",
            "should have known better", "this was a terrible idea",
            "nothing good could come of this", "she was going to regret this",
        ],
    },
    metaphors: {
        label: "Overused Metaphors",
        phrases: [
            "like a punch to the gut", "like ice water through her veins",
            "like a knife to the chest", "like fire and ice", "like coming home",
            "like the world had tilted on its axis", "like gravity pulling her in",
            "like a moth to a flame", "like she was drowning",
            "like she could finally breathe", "like the ground had shifted",
            "like a piece of her was missing", "storm brewing in his eyes",
            "walls she'd built around herself", "armor she wore",
        ],
    },
    backstory_trauma: {
        label: "Backstory & Trauma Hints",
        phrases: [
            "she never talked about it", "that was a long time ago",
            "he didn't ask and she was grateful", "some wounds never healed",
            "she'd learned not to need anyone", "wasn't going to make that mistake again",
            "kept everyone at arm's length", "no one had gotten this close before",
            "she'd built her walls high", "he was different she hated that he was different",
        ],
    },
    power_dynamics: {
        label: "Power Dynamics",
        phrases: [
            "something dangerous in his expression", "the kind of man you didn't say no to",
            "she didn't take orders", "he wasn't used to being told no",
            "let her think she had the upper hand", "she saw right through him",
            "he let her believe she was in control", "a silent war of wills",
            "neither willing to back down", "first one to look away loses",
        ],
    },
    scene_transitions: {
        label: "Scene Transitions",
        phrases: [
            "time passed in a blur", "she didn't remember how she got there",
            "before she knew what was happening", "it happened fast",
            "it seemed to happen in slow motion", "later she wouldn't remember",
            "by the time she realized", "the moment stretched",
            "the night wore on", "when she finally looked up",
        ],
    },
    filler: {
        label: "Filler Phrases",
        phrases: [
            "for a long moment", "for what felt like forever",
            "after what seemed like an eternity", "before either of them could speak",
            "without thinking", "on instinct", "against her better judgment",
            "before she could stop herself", "without meaning to",
        ],
    },
    dramatic: {
        label: "Dramatic Turns",
        phrases: [
            "that was the moment she knew", "everything changed with those words",
            "she would never forget the look on his face", "there was no taking it back now",
            "too late to pretend", "the damage was done",
            "it hung between them unspoken", "neither acknowledged what had just happened",
            "they both knew it wasn't really about that", "this was about so much more than",
        ],
    },
    self_reflection: {
        label: "Self-Reflection Clichés",
        phrases: [
            "stared at her reflection", "didn't recognize herself",
            "when had things gotten so complicated", "couldn't pinpoint the moment",
            "somewhere along the way", "without realizing it", "how had she let this happen",
            "this wasn't who she was", "she barely recognized the woman in the mirror",
        ],
    },
    melodrama: {
        label: "Melodrama",
        phrases: [
            "everything shattered in an instant", "the world would never look the same",
            "she would carry this moment always", "time felt meaningless",
            "nothing would ever be enough", "she was utterly completely lost",
            "undone by a single look", "destroyed by a single word",
            "she felt everything and nothing at once", "completely and terrifyingly alive",
        ],
    },
    misc: {
        label: "Miscellaneous",
        phrases: [
            "the corner of his mouth twitched", "something passed between them",
            "it was almost enough", "she almost told him the truth",
        ],
    },
};

// Flat array of all phrases with cluster refs
const ALL_SLOP_PHRASES = Object.entries(SLOP_CLUSTERS).flatMap(
    ([clusterId, cluster]) =>
        cluster.phrases.map(phrase => ({ phrase, clusterId, label: cluster.label }))
);

// ─── In-memory state ──────────────────────────────────────────────────────────

/** @type {{ phrase: string, clusterId: string, label: string, embedding: number[]|null }[]|null} */
let slopEmbeddings = null;

/** @type {{ clusterId: string, label: string, centroid: number[] }[]|null} */
let clusterCentroids = null;

let isComputingEmbeddings = false;

/** Message IDs currently being processed — prevents double-runs */
const processingQueue = new Set();

// ─── Settings ─────────────────────────────────────────────────────────────────

function getSettings() {
    if (!extension_settings[EXT_NAME]) {
        extension_settings[EXT_NAME] = structuredClone(DEFAULT_SETTINGS);
    }
    // Merge in any missing keys from DEFAULT_SETTINGS
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (extension_settings[EXT_NAME][key] === undefined) {
            extension_settings[EXT_NAME][key] = DEFAULT_SETTINGS[key];
        }
    }
    return extension_settings[EXT_NAME];
}

// ─── Embedding API ─────────────────────────────────────────────────────────────

/**
 * Compute an embedding vector for `text` using the configured API.
 * Returns null on failure.
 * @param {string} text
 * @returns {Promise<number[]|null>}
 */
async function getEmbedding(text) {
    const s = getSettings();
    try {
        let response;

        if (s.embed_api_type === "ollama") {
            response = await fetch(s.embed_api_url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(s.embed_api_key ? { "Authorization": `Bearer ${s.embed_api_key}` } : {}),
                },
                body: JSON.stringify({ model: s.embed_model, prompt: text }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            return data.embedding ?? null;

        } else {
            // OpenAI-compatible
            response = await fetch(s.embed_api_url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${s.embed_api_key}`,
                },
                body: JSON.stringify({ model: s.embed_model, input: text }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            return data.data?.[0]?.embedding ?? null;
        }
    } catch (err) {
        dbg(`Embedding error for "${text.slice(0, 40)}…":`, err.message);
        return null;
    }
}

// ─── Vector Math ───────────────────────────────────────────────────────────────

function cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na  += a[i] * a[i];
        nb  += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom === 0 ? 0 : dot / denom;
}

function averageVectors(vecs) {
    if (!vecs || vecs.length === 0) return null;
    const len = vecs[0].length;
    const sum = new Float64Array(len);
    for (const v of vecs) for (let i = 0; i < len; i++) sum[i] += v[i];
    return Array.from(sum).map(x => x / vecs.length);
}

// ─── Embedding Cache ───────────────────────────────────────────────────────────

const CACHE_KEY = `${EXT_NAME}_embed_cache_v2`;

function loadEmbeddingCache() {
    try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return false;
        const cached = JSON.parse(raw);
        const s = getSettings();
        if (
            cached.phraseCount === ALL_SLOP_PHRASES.length &&
            cached.model === s.embed_model &&
            Array.isArray(cached.embeddings)
        ) {
            slopEmbeddings = cached.embeddings;
            computeClusterCentroids();
            return true;
        }
    } catch (_) {}
    return false;
}

function saveEmbeddingCache() {
    try {
        const s = getSettings();
        localStorage.setItem(CACHE_KEY, JSON.stringify({
            phraseCount: ALL_SLOP_PHRASES.length,
            model: s.embed_model,
            embeddings: slopEmbeddings,
            savedAt: Date.now(),
        }));
    } catch (err) {
        console.warn(`[${EXT_NAME}] Cache save failed:`, err.message);
    }
}

function clearEmbeddingCache() {
    localStorage.removeItem(CACHE_KEY);
    slopEmbeddings = null;
    clusterCentroids = null;
}

// ─── Cluster Centroids ─────────────────────────────────────────────────────────

function computeClusterCentroids() {
    if (!slopEmbeddings) return;
    const map = {};
    for (const item of slopEmbeddings) {
        if (!item.embedding) continue;
        (map[item.clusterId] ??= []).push(item.embedding);
    }
    clusterCentroids = Object.entries(map).map(([clusterId, vecs]) => ({
        clusterId,
        label: SLOP_CLUSTERS[clusterId]?.label ?? clusterId,
        centroid: averageVectors(vecs),
    }));
    dbg(`Cluster centroids computed: ${clusterCentroids.length} clusters`);
}

// ─── Pre-compute All Embeddings ────────────────────────────────────────────────

/**
 * @param {(current: number, total: number, phrase: string) => void} [onProgress]
 */
async function computeAllEmbeddings(onProgress) {
    if (isComputingEmbeddings) return;
    isComputingEmbeddings = true;

    slopEmbeddings = [];
    const total = ALL_SLOP_PHRASES.length;

    for (let i = 0; i < total; i++) {
        const { phrase, clusterId, label } = ALL_SLOP_PHRASES[i];
        onProgress?.(i, total, phrase);

        const embedding = await getEmbedding(phrase);
        slopEmbeddings.push({ phrase, clusterId, label, embedding });

        // Throttle API requests slightly
        await new Promise(r => setTimeout(r, 40));
    }

    onProgress?.(total, total, "Done");
    computeClusterCentroids();
    saveEmbeddingCache();
    isComputingEmbeddings = false;
}

// ─── Sentence Splitting ────────────────────────────────────────────────────────

function splitIntoSentences(text) {
    // Prefer native Intl.Segmenter when available
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
        try {
            const seg = new Intl.Segmenter("en", { granularity: "sentence" });
            return [...seg.segment(text)]
                .map(s => s.segment)
                .filter(s => s.trim().length > 0);
        } catch (_) {}
    }
    // Regex fallback
    return (text.match(/[^.!?…]+(?:[.!?…]+(?=\s|$)|\s*$)/g) ?? [text])
        .map(s => s.trim())
        .filter(s => s.length > 0);
}

// ─── Slop Detection ────────────────────────────────────────────────────────────

/** Fast string-match detection */
function detectSlopFast(sentence) {
    const lower = sentence.toLowerCase();
    for (const { phrase, clusterId, label } of ALL_SLOP_PHRASES) {
        if (lower.includes(phrase.toLowerCase())) {
            return { detected: true, phrase, clusterId, label, method: "fast" };
        }
    }
    return { detected: false };
}

/** Semantic embedding-based detection */
async function detectSlopSemantic(sentence) {
    if (!slopEmbeddings?.length) return { detected: false, reason: "no_embeddings" };

    const sentVec = await getEmbedding(sentence);
    if (!sentVec) return { detected: false, reason: "embed_failed" };

    const threshold = getSettings().similarity_threshold;

    let bestPhrase = null;
    let bestSim    = 0;

    // Check individual phrase embeddings
    for (const item of slopEmbeddings) {
        if (!item.embedding) continue;
        const sim = cosineSimilarity(sentVec, item.embedding);
        if (sim > bestSim) {
            bestSim    = sim;
            bestPhrase = item;
        }
    }

    // Also check cluster centroids (catches paraphrase clusters)
    if (clusterCentroids) {
        for (const { clusterId, label, centroid } of clusterCentroids) {
            const sim = cosineSimilarity(sentVec, centroid);
            if (sim > bestSim) {
                bestSim    = sim;
                bestPhrase = { phrase: `[${label} pattern]`, clusterId, label };
            }
        }
    }

    if (bestSim >= threshold) {
        return {
            detected: true,
            phrase:    bestPhrase.phrase,
            clusterId: bestPhrase.clusterId,
            label:     bestPhrase.label,
            similarity: bestSim,
            method: "semantic",
        };
    }

    return { detected: false, similarity: bestSim };
}

/** Combined detection dispatcher */
async function detectSlop(sentence) {
    const mode = getSettings().detection_mode;

    if (mode === "fast") {
        return detectSlopFast(sentence);
    }

    if (mode === "semantic") {
        return detectSlopSemantic(sentence);
    }

    // "both" — fast first, then semantic
    const fast = detectSlopFast(sentence);
    if (fast.detected) return fast;
    return detectSlopSemantic(sentence);
}

// ─── Rewrite Engine ────────────────────────────────────────────────────────────

/**
 * Ask the configured LLM to rewrite a clichéd sentence.
 * Falls back to the original sentence on any error.
 */
async function rewriteSentence(sentence, context, slopInfo) {
    const s = getSettings();

    const prompt = s.rewrite_prompt
        .replace("{sentence}", sentence)
        .replace("{context}",  context ?? sentence)
        .replace("{phrase}",   slopInfo.phrase ?? "");

    try {
        let response;

        if (s.rewrite_api_type === "ollama") {
            response = await fetch(s.rewrite_api_url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(s.rewrite_api_key ? { "Authorization": `Bearer ${s.rewrite_api_key}` } : {}),
                },
                body: JSON.stringify({
                    model:    s.rewrite_model,
                    messages: [{ role: "user", content: prompt }],
                    stream:   false,
                }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            return (data.message?.content ?? sentence).trim();

        } else {
            // OpenAI-compatible
            response = await fetch(s.rewrite_api_url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${s.rewrite_api_key}`,
                },
                body: JSON.stringify({
                    model:      s.rewrite_model,
                    messages:   [{ role: "user", content: prompt }],
                    max_tokens: 400,
                }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            return (data.choices?.[0]?.message?.content ?? sentence).trim();
        }
    } catch (err) {
        dbg(`Rewrite error: ${err.message}`);
        return sentence; // keep original on failure
    }
}

// ─── Processing Pipeline ───────────────────────────────────────────────────────

/**
 * Process a full message string, returning cleaned text and a change log.
 * @param {string} text
 * @returns {Promise<{ text: string, modified: boolean, log: object[] }>}
 */
async function processMessage(text) {
    const s = getSettings();
    const sentences = splitIntoSentences(text);
    const out = [];
    let modified = false;
    const log = [];

    for (let i = 0; i < sentences.length; i++) {
        const sentence = sentences[i];

        if (sentence.trim().length < 8) {
            out.push(sentence);
            continue;
        }

        const detection = await detectSlop(sentence);

        if (!detection.detected) {
            out.push(sentence);
            continue;
        }

        modified = true;
        log.push({ sentence, ...detection });
        dbg(`Slop detected [${detection.method}] in: "${sentence.slice(0, 60)}…"`);

        if (s.action === "delete") {
            // Drop the sentence — add nothing
            continue;

        } else if (s.action === "rewrite") {
            const context = [
                sentences[i - 1] ?? "",
                sentence,
                sentences[i + 1] ?? "",
            ].filter(Boolean).join(" ");

            const rewritten = await rewriteSentence(sentence, context, detection);
            dbg(`  → Rewritten: "${rewritten.slice(0, 60)}…"`);
            out.push(rewritten);

        } else {
            // "flag" mode — wrap in marker for debugging
            out.push(`[SLOP|${detection.label}]: ${sentence}`);
        }
    }

    return {
        text: out.join(" ").replace(/\s{2,}/g, " ").trim(),
        modified,
        log,
    };
}

// ─── Pencil Badge ──────────────────────────────────────────────────────────────

function addPencilBadge(messageId, count) {
    const msgEl = $(`#chat .mes[mesid="${messageId}"]`);
    if (!msgEl.length) return;
    if (msgEl.find(".anti-slop-badge").length) return; // already added

    const badge = $(`<span
        class="anti-slop-badge"
        data-tooltip="Anti-Slop rewrote ${count} clichéd sentence${count > 1 ? "s" : ""}"
    >✏️</span>`);

    // Place it after the message timestamp
    const nameBlock = msgEl.find(".mes_block .ch_name");
    nameBlock.length ? nameBlock.append(badge) : msgEl.find(".mes_text").after(badge);
}

// ─── Event Handler ─────────────────────────────────────────────────────────────

async function onMessageRendered(messageId) {
    const s = getSettings();
    if (!s.enabled) return;
    if (processingQueue.has(messageId)) return;

    const context = getContext();
    const message = context.chat[messageId];

    if (!message || message.is_user || message.is_system) return;

    // Restore badge from saved state on re-render
    if (message.extra?.anti_slop_processed) {
        if (s.show_icon && message.extra?.anti_slop_modified) {
            addPencilBadge(messageId, message.extra.anti_slop_count ?? 1);
        }
        return;
    }

    // Semantic mode requires embeddings
    if (s.detection_mode !== "fast" && !slopEmbeddings) {
        dbg("Embeddings not ready; falling back to fast mode for this message.");
    }

    processingQueue.add(messageId);

    try {
        const result = await processMessage(message.mes);

        if (result.modified) {
            message.mes = result.text;
            message.extra ??= {};
            message.extra.anti_slop_modified  = true;
            message.extra.anti_slop_processed = true;
            message.extra.anti_slop_count     = result.log.length;

            // Update rendered text in DOM
            const mesTextEl = $(`#chat .mes[mesid="${messageId}"] .mes_text`);
            if (mesTextEl.length) {
                // Escape HTML, preserve newlines
                const safeHtml = result.text
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;")
                    .replace(/\n/g, "<br>");
                mesTextEl.html(safeHtml);
            }

            if (s.show_icon) {
                addPencilBadge(messageId, result.log.length);
            }

            await context.saveChat();
            dbg(`Message ${messageId}: ${result.log.length} slop phrase(s) handled.`);
        } else {
            message.extra ??= {};
            message.extra.anti_slop_processed = true;
        }
    } catch (err) {
        console.error(`[${EXT_NAME}] Error processing message ${messageId}:`, err);
    } finally {
        processingQueue.delete(messageId);
    }
}

// ─── Debug Helper ──────────────────────────────────────────────────────────────

function dbg(...args) {
    if (getSettings().debug_mode) {
        console.log(`[${EXT_NAME}]`, ...args);
    }
}

// ─── Settings UI ──────────────────────────────────────────────────────────────

const SETTINGS_HTML = /* html */`
<div id="anti-slop-panel">
    <div class="anti-slop-header">
        <h3>✏️ Anti-Slop</h3>
        <div class="anti-slop-toggle-wrap">
            <label for="anti-slop-enabled">Enabled</label>
            <input type="checkbox" id="anti-slop-enabled">
        </div>
    </div>

    <!-- Detection -->
    <div class="anti-slop-section">
        <h4>Detection</h4>
        <label>Mode
            <select id="anti-slop-detection-mode">
                <option value="fast">Fast — string matching only</option>
                <option value="semantic">Semantic — embeddings only</option>
                <option value="both">Both — fast first, then semantic</option>
            </select>
        </label>
        <label>
            <div class="anti-slop-threshold-row">
                <span>Similarity threshold</span>
                <span id="anti-slop-threshold-val">0.82</span>
            </div>
            <input type="range" id="anti-slop-threshold" min="0.50" max="0.99" step="0.01" value="0.82">
        </label>
    </div>

    <!-- Action -->
    <div class="anti-slop-section">
        <h4>Action when slop is detected</h4>
        <div class="anti-slop-radio-group">
            <label><input type="radio" name="anti-slop-action" value="rewrite"> Rewrite with LLM</label>
            <label><input type="radio" name="anti-slop-action" value="delete">  Delete sentence</label>
            <label><input type="radio" name="anti-slop-action" value="flag">    Flag only (debug)</label>
        </div>
    </div>

    <!-- Embedding API -->
    <div class="anti-slop-section" id="anti-slop-embed-section">
        <h4>Embedding API</h4>
        <label>Type
            <select id="anti-slop-embed-type">
                <option value="ollama">Ollama</option>
                <option value="openai">OpenAI-compatible</option>
            </select>
        </label>
        <label>Endpoint URL
            <input type="text" id="anti-slop-embed-url" placeholder="http://localhost:11434/api/embeddings">
        </label>
        <label>API Key <small>(optional)</small>
            <input type="password" id="anti-slop-embed-key" placeholder="sk-…">
        </label>
        <label>Model
            <input type="text" id="anti-slop-embed-model" placeholder="nomic-embed-text">
        </label>
        <div class="anti-slop-btn-row">
            <button id="anti-slop-compute-btn" class="menu_button">🧮 Pre-compute Embeddings</button>
            <button id="anti-slop-clear-cache-btn" class="menu_button anti-slop-danger">🗑️ Clear Cache</button>
        </div>
        <div id="anti-slop-embed-progress" style="display:none">
            <progress id="anti-slop-progress-bar" max="100" value="0"></progress>
            <span id="anti-slop-progress-text"></span>
        </div>
        <div id="anti-slop-embed-status"></div>
    </div>

    <!-- Rewrite API -->
    <div class="anti-slop-section" id="anti-slop-rewrite-section">
        <h4>Rewrite API</h4>
        <label>Type
            <select id="anti-slop-rewrite-type">
                <option value="ollama">Ollama</option>
                <option value="openai">OpenAI-compatible</option>
            </select>
        </label>
        <label>Endpoint URL
            <input type="text" id="anti-slop-rewrite-url" placeholder="http://localhost:11434/api/chat">
        </label>
        <label>API Key <small>(optional)</small>
            <input type="password" id="anti-slop-rewrite-key" placeholder="sk-…">
        </label>
        <label>Model
            <input type="text" id="anti-slop-rewrite-model" placeholder="mistral">
        </label>
    </div>

    <!-- Rewrite prompt -->
    <div class="anti-slop-section" id="anti-slop-prompt-section">
        <h4>Rewrite Prompt</h4>
        <textarea id="anti-slop-prompt" rows="6"></textarea>
        <p class="anti-slop-small">
            Variables: <code>{sentence}</code> — flagged sentence &nbsp;|&nbsp;
            <code>{context}</code> — surrounding text &nbsp;|&nbsp;
            <code>{phrase}</code> — matched cliché
        </p>
    </div>

    <!-- Display -->
    <div class="anti-slop-section">
        <h4>Display</h4>
        <label class="anti-slop-check-row">
            <input type="checkbox" id="anti-slop-show-icon"> Show ✏️ badge on modified messages
        </label>
        <label class="anti-slop-check-row">
            <input type="checkbox" id="anti-slop-debug"> Debug mode (console logging)
        </label>
    </div>
</div>
`;

function initSettingsPanel() {
    const s = getSettings();

    // Inject HTML into the ST extensions settings panel
    $("#extensions_settings").append(SETTINGS_HTML);

    // ── Bind all controls ────────────────────────────────────────────────────

    $("#anti-slop-enabled")
        .prop("checked", s.enabled)
        .on("change", function () { getSettings().enabled = this.checked; saveSettingsDebounced(); });

    $("#anti-slop-detection-mode")
        .val(s.detection_mode)
        .on("change", function () {
            getSettings().detection_mode = this.value;
            saveSettingsDebounced();
            refreshSectionVisibility();
        });

    $("#anti-slop-threshold")
        .val(s.similarity_threshold)
        .on("input", function () {
            const v = parseFloat(this.value);
            $("#anti-slop-threshold-val").text(v.toFixed(2));
            getSettings().similarity_threshold = v;
            saveSettingsDebounced();
        });
    $("#anti-slop-threshold-val").text(s.similarity_threshold.toFixed(2));

    $(`input[name="anti-slop-action"][value="${s.action}"]`).prop("checked", true);
    $("input[name='anti-slop-action']").on("change", function () {
        getSettings().action = this.value;
        saveSettingsDebounced();
        refreshSectionVisibility();
    });

    // Embedding API
    $("#anti-slop-embed-type")
        .val(s.embed_api_type)
        .on("change", function () { getSettings().embed_api_type = this.value; saveSettingsDebounced(); });
    $("#anti-slop-embed-url")
        .val(s.embed_api_url)
        .on("change", function () { getSettings().embed_api_url = this.value; clearEmbeddingCache(); saveSettingsDebounced(); });
    $("#anti-slop-embed-key")
        .val(s.embed_api_key)
        .on("change", function () { getSettings().embed_api_key = this.value; saveSettingsDebounced(); });
    $("#anti-slop-embed-model")
        .val(s.embed_model)
        .on("change", function () { getSettings().embed_model = this.value; clearEmbeddingCache(); saveSettingsDebounced(); });

    // Rewrite API
    $("#anti-slop-rewrite-type")
        .val(s.rewrite_api_type)
        .on("change", function () { getSettings().rewrite_api_type = this.value; saveSettingsDebounced(); });
    $("#anti-slop-rewrite-url")
        .val(s.rewrite_api_url)
        .on("change", function () { getSettings().rewrite_api_url = this.value; saveSettingsDebounced(); });
    $("#anti-slop-rewrite-key")
        .val(s.rewrite_api_key)
        .on("change", function () { getSettings().rewrite_api_key = this.value; saveSettingsDebounced(); });
    $("#anti-slop-rewrite-model")
        .val(s.rewrite_model)
        .on("change", function () { getSettings().rewrite_model = this.value; saveSettingsDebounced(); });

    // Prompt
    $("#anti-slop-prompt")
        .val(s.rewrite_prompt)
        .on("change", function () { getSettings().rewrite_prompt = this.value; saveSettingsDebounced(); });

    // Display
    $("#anti-slop-show-icon")
        .prop("checked", s.show_icon)
        .on("change", function () { getSettings().show_icon = this.checked; saveSettingsDebounced(); });
    $("#anti-slop-debug")
        .prop("checked", s.debug_mode)
        .on("change", function () { getSettings().debug_mode = this.checked; saveSettingsDebounced(); });

    // Pre-compute embeddings
    $("#anti-slop-compute-btn").on("click", async function () {
        if (isComputingEmbeddings) return;

        clearEmbeddingCache();
        $(this).prop("disabled", true).text("⏳ Computing…");
        $("#anti-slop-embed-progress").show();
        $("#anti-slop-embed-status").text("");

        await computeAllEmbeddings((cur, total, phrase) => {
            const pct = Math.round((cur / total) * 100);
            $("#anti-slop-progress-bar").val(pct);
            $("#anti-slop-progress-text").text(`${cur} / ${total} — "${phrase}"`);
        });

        $("#anti-slop-embed-progress").hide();
        $(this).prop("disabled", false).text("🧮 Pre-compute Embeddings");
        refreshEmbedStatus();
    });

    // Clear cache
    $("#anti-slop-clear-cache-btn").on("click", function () {
        clearEmbeddingCache();
        refreshEmbedStatus();
    });

    refreshSectionVisibility();
    refreshEmbedStatus();
}

function refreshSectionVisibility() {
    const s = getSettings();
    const needsEmbed  = s.detection_mode !== "fast";
    const needsRewrite = s.action === "rewrite";

    $("#anti-slop-embed-section").toggle(needsEmbed);
    $("#anti-slop-rewrite-section").toggle(needsRewrite);
    $("#anti-slop-prompt-section").toggle(needsRewrite);
}

function refreshEmbedStatus() {
    if (!slopEmbeddings) {
        $("#anti-slop-embed-status").text(`⚠️ No cached embeddings — click "Pre-compute" before using semantic mode.`);
        return;
    }
    const ready = slopEmbeddings.filter(e => e.embedding).length;
    const total  = slopEmbeddings.length;
    const clusters = clusterCentroids?.length ?? 0;
    $("#anti-slop-embed-status").text(
        `✅ ${ready} / ${total} phrase embeddings cached — ${clusters} clusters.`
    );
}

// ─── Init ──────────────────────────────────────────────────────────────────────

jQuery(async () => {
    getSettings(); // ensure defaults exist

    // Try to restore embeddings from localStorage cache
    if (loadEmbeddingCache()) {
        console.log(`[${EXT_NAME}] Loaded ${slopEmbeddings.length} embeddings from cache (${clusterCentroids?.length} clusters).`);
    }

    // Wire up the message post-processor
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, onMessageRendered);

    // Build settings panel
    initSettingsPanel();

    console.log(`[${EXT_NAME}] Ready — ${ALL_SLOP_PHRASES.length} slop phrases across ${Object.keys(SLOP_CLUSTERS).length} clusters.`);
});
