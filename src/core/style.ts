import {
  catalogForMode,
  descriptorCapability,
  descriptorCapabilityWarning,
  getCatalog,
  getDescriptor,
  toDescriptorRef,
} from "./catalog";
import type {
  CatalogEntry,
  DescriptorInfo,
  DescriptorRef,
  Mode,
  StyleAmbiguity,
  StyleCandidate,
  StyleConflict,
  StyleControlSuggestions,
  StyleDescribeResult,
  StyleResolution,
  StyleUnsupported,
} from "../types";
import { MODES } from "../types";

interface DescriptorAlternative {
  descriptors: string[];
  controls?: StyleControlSuggestions;
}

interface Concept {
  id: string;
  label: string;
  patterns: string[];
  kind?: "descriptor" | "control";
  /** Used only when the caller did not specify a mode. */
  inferMode?: Mode;
  mapping?: Partial<Record<Mode | "default", DescriptorAlternative>>;
  ambiguous?: Partial<Record<Mode | "default", StyleCandidate[]>>;
  control?: { positive?: StyleControlSuggestions; negative?: StyleControlSuggestions };
  unsupportedMessage?: string;
  alternatives?: string[];
  ignoreNegation?: boolean;
}

const ALL: Mode[] = [...MODES];

function allOf(descriptors: string[], controls?: StyleControlSuggestions): Pick<Concept, "mapping"> {
  return { mapping: { default: controls ? { descriptors, controls } : { descriptors } } };
}

function inModes(
  table: Partial<Record<Mode, DescriptorAlternative>>,
  fallback?: DescriptorAlternative,
): Pick<Concept, "mapping"> {
  return { mapping: fallback ? { ...table, default: fallback } : table };
}

const CONCEPTS: Concept[] = [
  // ----- Cross-parameter controls -----
  {
    id: "hitsounds",
    label: "hitsounds",
    patterns: ["\\bhitsounds?\\b", "\\bhitsounded\\b"],
    kind: "control",
    control: { positive: { hitsounded: true }, negative: { hitsounded: false } },
  },
  {
    id: "variable-timing",
    label: "variable timing",
    patterns: [
      "\\bvariable (?:bpm|timing)\\b",
      "\\bbpm changes?\\b",
      "\\bchanging (?:bpm|tempo)\\b",
      "\\btempo changes?\\b",
      "\\blive (?:drums|timing|instruments)\\b",
      "\\bnon constant (?:bpm|tempo)\\b",
    ],
    kind: "control",
    control: { positive: { superTiming: true } },
  },
  {
    id: "old-school",
    label: "old-school",
    patterns: ["\\bold school\\b", "\\boldstyle\\b", "\\bold style(?: revival)?\\b", "\\bold mapping style\\b", "\\bnostalgic\\b"],
    ...inModes({ osu: { descriptors: ["expression/old-style revival"], controls: { year: 2012 } } }),
    unsupportedMessage: "Old-school is an osu!standard style descriptor; specify mode osu!standard to use it.",
  },
  {
    id: "inis",
    label: "iNiS-style",
    patterns: ["\\binis\\b", "\\binis style\\b"],
    ...inModes({ osu: { descriptors: ["expression/iNiS-style"], controls: { year: 2009 } } }),
    unsupportedMessage: "iNiS-style is an osu!standard style descriptor; specify mode osu!standard to use it.",
  },
  {
    id: "modern",
    label: "modern",
    patterns: ["\\bmodern\\b"],
    kind: "control",
    control: { positive: { year: 2024 } },
  },

  // ----- Mania-specific patterns (before generic jump/stream/tech/rice) -----
  {
    id: "jumpstream",
    label: "jumpstream",
    patterns: ["\\bjump ?streams?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/jumpstream"] } }),
    unsupportedMessage: "Jumpstream is an osu!mania descriptor.",
  },
  {
    id: "handstream",
    label: "handstream",
    patterns: ["\\bhand ?streams?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/handstream"] } }),
    unsupportedMessage: "Handstream is an osu!mania descriptor.",
  },
  {
    id: "quadstream",
    label: "quadstream",
    patterns: ["\\bquad ?streams?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/quadstream"] } }),
    unsupportedMessage: "Quadstream is an osu!mania descriptor.",
  },
  {
    id: "chordjack",
    label: "chordjack",
    patterns: ["\\bchord ?jacks?\\b", "\\bcj\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/chordjack"] } }),
    unsupportedMessage: "Chordjack is an osu!mania descriptor.",
  },
  {
    id: "speedjack",
    label: "speedjack",
    patterns: ["\\bspeed ?jacks?\\b", "\\bspeedjack\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["skillset/speedjack"] } }),
    unsupportedMessage: "Speedjack is an osu!mania descriptor.",
  },
  {
    id: "wristjack",
    label: "wristjack",
    patterns: ["\\bwrist ?jacks?\\b", "\\bwristjack\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["skillset/wristjack"] } }),
    unsupportedMessage: "Wristjack is an osu!mania descriptor.",
  },
  {
    id: "longjack",
    label: "longjack",
    patterns: ["\\blong ?jacks?\\b", "\\blongjack\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/longjack"] } }),
    unsupportedMessage: "Longjack is an osu!mania descriptor.",
  },
  {
    id: "chordstream",
    label: "chordstream",
    patterns: ["\\bchord ?streams?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/chordstream"] } }),
    unsupportedMessage: "Chordstream is an osu!mania descriptor.",
  },
  {
    id: "ln-coordination",
    label: "LN coordination",
    patterns: ["\\bln coordination\\b", "\\blong note coordination\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/LN coordination"] } }),
    unsupportedMessage: "LN coordination is an osu!mania descriptor.",
  },
  {
    id: "ln-density",
    label: "dense LN",
    patterns: [
      "\\bln density\\b",
      "\\bdense (?:ln|long notes?)\\b",
      "\\b(?:ln|long note) heavy\\b",
      "\\blots of (?:ln|long notes?)\\b",
      "\\bheavy (?:ln|long notes?)\\b",
    ],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/LN density"] } }),
    unsupportedMessage: "LN density is an osu!mania descriptor.",
  },
  {
    id: "ln-release",
    label: "LN release",
    patterns: ["\\bln release\\b", "\\brelease focused\\b", "\\blong note releases?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/LN release"] } }),
    unsupportedMessage: "LN release is an osu!mania descriptor.",
  },
  {
    id: "ln-inverse",
    label: "inverse LN",
    patterns: ["\\bln inverse\\b", "\\binverse (?:ln|long notes?)\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["gimmick/LN inverse"] } }),
    unsupportedMessage: "Inverse LN is an osu!mania descriptor.",
  },
  {
    id: "ln-generic",
    label: "LN",
    patterns: ["\\blns?\\b", "\\blong notes?\\b", "\\blong note maps?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/LN mixed "] } }),
    unsupportedMessage: "Long-note descriptors are osu!mania-specific.",
  },
  {
    id: "technical-hybrid",
    label: "technical hybrid",
    patterns: ["\\btechnical hybrid\\b", "\\btech hybrid\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["skillset/tech", "tech/technical hybrid"] } }),
    unsupportedMessage: "Technical hybrid is an osu!mania descriptor.",
  },
  {
    id: "complex-snap",
    label: "complex snaps",
    patterns: ["\\bcomplex snaps?\\b", "\\bcomplex snapping\\b", "\\bunusual snaps?\\b", "\\bmixed snaps?\\b"],
    ...inModes({
      osu: { descriptors: ["skillset/tech"] },
      taiko: { descriptors: ["skillset/tech", "tech/complex snap"] },
      catch: { descriptors: ["skillset/tech", "tech/complex snap"] },
      mania: { descriptors: ["skillset/tech", "tech/complex snap"] },
    }),
  },
  {
    id: "mixed-rice",
    label: "rice",
    patterns: ["\\bmixed rice\\b", "\\brice\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/mixed rice"] } }),
    unsupportedMessage: "Rice is an osu!mania descriptor.",
  },
  {
    id: "generic-hybrid",
    label: "generic hybrid",
    patterns: ["\\bgeneric hybrid\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/generic hybrid"] } }),
    unsupportedMessage: "Generic hybrid is an osu!mania descriptor.",
  },
  {
    id: "tiebreaker",
    label: "tiebreaker",
    patterns: ["\\btie ?breakers?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/tiebreaker"] } }),
    unsupportedMessage: "Tiebreaker is an osu!mania descriptor.",
  },
  {
    id: "o2jam",
    label: "o2jam",
    patterns: ["\\bo2 ?jam\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/o2jam"] } }),
    unsupportedMessage: "o2jam is an osu!mania descriptor.",
  },
  {
    id: "n-plus-one",
    label: "N+1",
    patterns: ["\\bn\\s*\\+\\s*1\\b", "\\bn plus 1\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/N+1"] } }),
    unsupportedMessage: "N+1 is an osu!mania descriptor.",
  },
  {
    id: "dump",
    label: "dump",
    patterns: ["\\bdump(?:y|s)?\\b"],
    inferMode: "mania",
    ...inModes({ mania: { descriptors: ["style/dump"] } }),
    unsupportedMessage: "Dump is an osu!mania descriptor.",
  },
  {
    id: "generic-jack",
    label: "jack",
    patterns: ["\\bjacks?\\b", "\\bjacky\\b", "\\bminijacks?\\b"],
    inferMode: "mania",
    ...inModes({}),
    ambiguous: {
      default: [
        {
          label: "Longjack (long jack chains)",
          modes: ["mania"],
          descriptors: ["style/longjack"],
          description: "Long chains of consecutive notes on the same column.",
        },
        {
          label: "Chordjack (evenly spaced chords/jacks)",
          modes: ["mania"],
          descriptors: ["style/chordjack"],
          description: "Evenly spaced chords, with several consecutive notes stacked on the same columns.",
        },
        {
          label: "Speedjack (short fast jacks)",
          modes: ["mania"],
          descriptors: ["skillset/speedjack"],
          description: "Short jack sequences with a fast timeframe between consecutive stacked notes.",
        },
        {
          label: "Wristjack (dense chordjacks)",
          modes: ["mania"],
          descriptors: ["skillset/wristjack"],
          description: "Fast and/or dense chordjack patterns that use wrist movement.",
        },
      ],
    },
    unsupportedMessage: "Jack descriptors are osu!mania-specific.",
  },

  // ----- Taiko-specific descriptors -----
  {
    id: "taiko-tnt",
    label: "TNT",
    patterns: ["\\btnt\\b", "\\btaiko no tatsujin\\b"],
    inferMode: "taiko",
    ...inModes({ taiko: { descriptors: ["style/tnt"] } }),
    unsupportedMessage: "TNT style is an osu!taiko descriptor.",
  },
  {
    id: "taikosu",
    label: "taikosu",
    patterns: ["\\btaikosu\\b"],
    inferMode: "taiko",
    ...inModes({ taiko: { descriptors: ["style/taikosu"] } }),
    unsupportedMessage: "Taikosu is an osu!taiko descriptor.",
  },
  {
    id: "vocal",
    label: "vocal",
    patterns: ["\\bvocal(?:s| focused| focus| heavy)?\\b"],
    ...inModes({ taiko: { descriptors: ["style/vocal"] } }),
    unsupportedMessage: "Vocal-focused mapping is an osu!taiko descriptor; specify mode taiko to use it.",
    alternatives: ["For osu!standard, choose a different style descriptor or omit this term."],
  },
  {
    id: "finisher-heavy",
    label: "finisher-heavy",
    patterns: ["\\bfinishers?\\b", "\\bfinisher heavy\\b", "\\bfinisher focused\\b"],
    ...inModes({ taiko: { descriptors: ["style/finisher-heavy"] } }),
    unsupportedMessage: "Finisher-heavy is an osu!taiko descriptor; specify mode taiko to use it.",
  },
  {
    id: "mono-heavy",
    label: "mono-heavy",
    patterns: ["\\bmono heavy\\b", "\\bmonocolou?r\\b", "\\bmono map\\b"],
    ...inModes({ taiko: { descriptors: ["style/mono-heavy"] } }),
    unsupportedMessage: "Mono-heavy is an osu!taiko descriptor; specify mode taiko to use it.",
  },
  {
    id: "double-bpm",
    label: "double BPM",
    patterns: ["\\bdouble bpm\\b", "\\bdouble time\\b"],
    ...inModes({ taiko: { descriptors: ["style/double bpm"] } }),
    unsupportedMessage: "The double-BPM style descriptor is osu!taiko-specific; specify mode taiko to use it.",
  },
  {
    id: "convert",
    label: "convert",
    patterns: ["\\bconvert(?:ed)?(?: map)?\\b"],
    ...inModes({
      taiko: { descriptors: ["style/convert"] },
      catch: { descriptors: ["style/convert"] },
    }),
    ambiguous: {
      default: [
        { label: "osu!taiko convert", modes: ["taiko"], descriptors: ["style/convert"], description: "Imitates converted osu!taiko maps." },
        { label: "osu!catch convert", modes: ["catch"], descriptors: ["style/convert"], description: "Imitates converted osu!catch maps with irregular structure and distances." },
      ],
    },
    unsupportedMessage: "Convert-style descriptors are available for osu!taiko and osu!catch.",
  },
  {
    id: "barlines",
    label: "barlines",
    patterns: ["\\bbar ?lines?\\b"],
    ...inModes({ taiko: { descriptors: ["gimmick/barlines"] } }),
    unsupportedMessage: "Barlines are an osu!taiko descriptor; specify mode taiko to use it.",
  },
  {
    id: "yellow-notes",
    label: "yellow notes",
    patterns: ["\\byellow notes?\\b", "\\byellows\\b"],
    ...inModes({ taiko: { descriptors: ["gimmick/yellow notes"] } }),
    unsupportedMessage: "Yellow notes are an osu!taiko descriptor; specify mode taiko to use it.",
  },
  {
    id: "reversed-taiko",
    label: "reversed",
    patterns: ["\\breversed\\b"],
    ...inModes({ taiko: { descriptors: ["gimmick/reversed"] } }),
    unsupportedMessage: "Reversed patterns are an osu!taiko descriptor; specify mode taiko to use it.",
  },
  {
    id: "mirrored-taiko",
    label: "mirrored",
    patterns: ["\\bmirrored\\b"],
    ...inModes({ taiko: { descriptors: ["gimmick/mirrored"] } }),
    unsupportedMessage: "Mirrored patterns are an osu!taiko descriptor; specify mode taiko to use it.",
  },

  // ----- Catch-specific descriptors -----
  {
    id: "no-hyperdashes",
    label: "no hyperdashes",
    patterns: [
      "\\bno hyper ?dash(?:es)?\\b",
      "\\bwithout hyper ?dash(?:es)?\\b",
      "\\bhyper ?dash ?less\\b",
      "\\bno hyperdashes\\b",
    ],
    ignoreNegation: true,
    inferMode: "catch",
    ...inModes({ catch: { descriptors: ["gimmick/no hyperdashes"] } }),
    unsupportedMessage: "No-hyperdash maps are an osu!catch descriptor.",
  },
  {
    id: "hyperwalks",
    label: "hyperwalks",
    patterns: ["\\bhyper ?walks?\\b"],
    inferMode: "catch",
    ...inModes({ catch: { descriptors: ["tech/hyperwalks"] } }),
    unsupportedMessage: "Hyperwalks are an osu!catch descriptor.",
  },
  {
    id: "wiggles",
    label: "wiggles",
    patterns: ["\\bwiggles?\\b", "\\bwiggly\\b"],
    inferMode: "catch",
    ...inModes({ catch: { descriptors: ["tech/wiggles"] } }),
    unsupportedMessage: "Wiggles are an osu!catch descriptor.",
  },
  {
    id: "antiflow",
    label: "antiflow",
    patterns: ["\\banti ?flow\\b"],
    inferMode: "catch",
    ...inModes({ catch: { descriptors: ["tech/antiflow"] } }),
    unsupportedMessage: "Antiflow is an osu!catch descriptor.",
  },
  {
    id: "flow-catch",
    label: "flow",
    patterns: ["\\bflow map\\b", "\\bflow focused\\b", "\\bcatch flow\\b", "\\bflow\\b(?!\\s*aim)"],
    ...inModes({
      osu: { descriptors: ["skillset/streams", "streams/flow aim"] },
      catch: { descriptors: ["tech/flow"] },
    }),
    ambiguous: {
      default: [
        {
          label: "osu!standard flow aim",
          modes: ["osu"],
          descriptors: ["skillset/streams", "streams/flow aim"],
          description: "Continuous cursor movement, usually combining wide angles with little time between objects.",
        },
        {
          label: "osu!catch flow",
          modes: ["catch"],
          descriptors: ["tech/flow"],
          description: "Natural and intuitive catch movement patterns.",
        },
      ],
    },
    unsupportedMessage: "Flow descriptors are available for osu!standard (flow aim) and osu!catch (tech/flow).",
    alternatives: ["Use 'flow aim' for osu!standard or specify mode catch."],
  },
  {
    id: "long-sliders-catch",
    label: "long sliders",
    patterns: ["\\blong sliders?\\b"],
    ...inModes({ catch: { descriptors: ["gimmick/long sliders"] } }),
    unsupportedMessage: "Long-slider catch gameplay is an osu!catch descriptor; specify mode catch to use it.",
  },
  {
    id: "spinner-heavy",
    label: "spinner-heavy",
    patterns: ["\\bspinner heavy\\b", "\\blots of spinners?\\b", "\\bspinner focused\\b"],
    ...inModes({ catch: { descriptors: ["gimmick/spinner-heavy"] } }),
    unsupportedMessage: "Spinner-heavy is an osu!catch descriptor; specify mode catch to use it.",
  },
  {
    id: "dodge-the-beat",
    label: "dodge the beat",
    patterns: ["\\bdodge the beat\\b", "\\bdodge map\\b"],
    inferMode: "catch",
    ...inModes({ catch: { descriptors: ["gimmick/dodge the beat"] } }),
    unsupportedMessage: "Dodge the beat is an osu!catch descriptor.",
  },

  // ----- Detailed osu!standard tech and jumps (before generic terms) -----
  {
    id: "slider-tech",
    label: "slider tech",
    patterns: ["\\bslider tech\\b", "\\bslider heavy tech\\b"],
    ...inModes({ osu: { descriptors: ["skillset/tech", "tech/slider tech"] } }),
    unsupportedMessage: "Slider tech is an osu!standard descriptor.",
  },
  {
    id: "aim-control",
    label: "aim control",
    patterns: ["\\baim control\\b"],
    ...inModes({ osu: { descriptors: ["skillset/tech", "tech/aim control"] } }),
    unsupportedMessage: "Aim control is an osu!standard descriptor.",
  },
  {
    id: "finger-control",
    label: "finger control",
    patterns: ["\\bfinger control\\b", "\\bfingercontrol\\b"],
    ...inModes({ osu: { descriptors: ["skillset/tech", "tech/finger control"] } }),
    unsupportedMessage: "Finger control is an osu!standard descriptor.",
  },
  {
    id: "tech",
    label: "tech",
    patterns: ["\\btech(?:y|nical)?\\b"],
    ...inModes({
      osu: { descriptors: ["skillset/tech"] },
      taiko: { descriptors: ["skillset/tech", "tech/complex snap"] },
      catch: { descriptors: ["skillset/tech"] },
      mania: { descriptors: ["skillset/tech"] },
    }),
  },
  {
    id: "jump-stamina",
    label: "jump stamina",
    patterns: ["\\bjump stamina\\b", "\\bstamina jumps?\\b", "\\baim stamina\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/stamina"] } }),
    unsupportedMessage: "Jump stamina is an osu!standard descriptor.",
  },
  {
    id: "wide-jumps",
    label: "wide jumps",
    patterns: ["\\bwide (?:jumps?|aim|angles?|patterns?)\\b", "\\bbig jumps?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/wide"] } }),
    unsupportedMessage: "Wide jumps are an osu!standard descriptor.",
  },
  {
    id: "sharp-jumps",
    label: "sharp jumps",
    patterns: ["\\bsharp\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/sharp"] } }),
    unsupportedMessage: "Sharp jumps are an osu!standard descriptor.",
  },
  {
    id: "linear-jumps",
    label: "linear jumps",
    patterns: ["\\blinear (?:jumps?|aim|patterns?|flow)\\b", "\\bstraight (?:jumps?|lines?|aim)\\b", "\\bline jumps?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/linear"] } }),
    unsupportedMessage: "Linear jumps are an osu!standard descriptor.",
  },
  {
    id: "triangle-jumps",
    label: "triangle jumps",
    patterns: ["\\btriangular (?:jumps?|patterns?)\\b", "\\btriangle (?:jumps?|patterns?)\\b", "\\btriangles?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/triangles"] } }),
    unsupportedMessage: "Triangle jumps are an osu!standard descriptor.",
  },
  {
    id: "square-jumps",
    label: "square jumps",
    patterns: ["\\bsquare (?:jumps?|patterns?)\\b", "\\bsquares\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/squares"] } }),
    unsupportedMessage: "Square jumps are an osu!standard descriptor.",
  },
  {
    id: "star-jumps",
    label: "star jumps",
    patterns: ["\\bstars? (?:jumps?|patterns?)\\b", "\\bpentagon (?:jumps?|patterns?)\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/stars"] } }),
    unsupportedMessage: "Star jumps are an osu!standard descriptor.",
  },
  {
    id: "cross-screen",
    label: "cross-screen jumps",
    patterns: ["\\bcross screen\\b", "\\bcross map\\b", "\\bopposite sides?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/cross-screen"] } }),
    unsupportedMessage: "Cross-screen jumps are an osu!standard descriptor.",
  },
  {
    id: "back-and-forth",
    label: "back-and-forth jumps",
    patterns: ["\\bback and forth\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/back and forth"] } }),
    unsupportedMessage: "Back-and-forth jumps are an osu!standard descriptor.",
  },
  {
    id: "freeform-jumps",
    label: "freeform jumps",
    patterns: ["\\bfree ?form jumps?\\b", "\\bfree jumps?\\b", "\\bunstructured jumps?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps", "jumps/freeform"] } }),
    unsupportedMessage: "Freeform jumps are an osu!standard descriptor.",
  },
  {
    id: "jumps",
    label: "jumps",
    patterns: ["\\bjumps?\\b", "\\bjumpy\\b"],
    ...inModes({
      osu: { descriptors: ["skillset/jumps"] },
      mania: { descriptors: ["style/jumpstream"] },
      catch: { descriptors: ["tech/jump"] },
    }),
    unsupportedMessage: "Jumps are not available as a descriptor for this mode.",
    alternatives: ["For osu!taiko, choose a different pattern descriptor."],
  },
  {
    id: "aim",
    label: "aim",
    patterns: ["(?<!flow )\\baim(?:ing)?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/jumps"] } }),
    unsupportedMessage: "Generic aim maps are an osu!standard descriptor.",
    alternatives: ["For flow aim specifically, say 'flow aim'."],
  },

  // ----- Streams -----
  {
    id: "flow-aim",
    label: "flow aim",
    patterns: ["\\bflow ?aim\\b"],
    ...inModes({ osu: { descriptors: ["skillset/streams", "streams/flow aim"] } }),
    unsupportedMessage: "Flow aim is an osu!standard descriptor.",
  },
  {
    id: "spaced-streams",
    label: "spaced streams",
    patterns: ["\\bspaced streams?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/streams", "streams/spaced streams"] } }),
    unsupportedMessage: "Spaced streams are an osu!standard descriptor.",
  },
  {
    id: "cutstreams",
    label: "cutstreams",
    patterns: ["\\bcut ?streams?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/streams", "streams/cutstreams"] } }),
    unsupportedMessage: "Cutstreams are an osu!standard descriptor.",
  },
  {
    id: "stream-stamina",
    label: "stream stamina",
    patterns: ["\\bstream stamina\\b", "\\bstamina streams?\\b"],
    ...inModes({
      osu: { descriptors: ["skillset/streams", "streams/stamina"] },
      taiko: { descriptors: ["skillset/streams", "streams/stamina"] },
      mania: { descriptors: ["skillset/streams", "streams/stamina"] },
    }),
    unsupportedMessage: "Stream-stamina descriptors are not available for osu!catch.",
  },
  {
    id: "stamina",
    label: "stamina",
    patterns: ["\\bstamina\\b"],
    ...inModes({
      taiko: { descriptors: ["skillset/streams", "streams/stamina"] },
      mania: { descriptors: ["skillset/streams", "streams/stamina"] },
    }),
    ambiguous: {
      osu: [
        {
          label: "Stream stamina",
          modes: ["osu", "taiko", "mania"],
          descriptors: ["skillset/streams", "streams/stamina"],
          description: "Dense, sustained tapping over long periods.",
        },
        {
          label: "Jump stamina",
          modes: ["osu"],
          descriptors: ["skillset/jumps", "jumps/stamina"],
          description: "Aiming spaced jumps over long periods.",
        },
      ],
      default: [
        {
          label: "Stream stamina",
          modes: ["osu", "taiko", "mania"],
          descriptors: ["skillset/streams", "streams/stamina"],
          description: "Dense, sustained tapping over long periods.",
        },
        {
          label: "Jump stamina",
          modes: ["osu"],
          descriptors: ["skillset/jumps", "jumps/stamina"],
          description: "Aiming spaced jumps over long periods.",
        },
      ],
    },
    unsupportedMessage: "Stamina descriptors are not available for osu!catch.",
  },
  {
    id: "bursts",
    label: "bursts",
    patterns: ["\\bbursts?\\b", "\\bbursty\\b"],
    ...allOf(["skillset/streams", "streams/bursts"]),
  },
  {
    id: "doubles",
    label: "doubles",
    patterns: ["\\bdoubles\\b", "\\bdouble streams?\\b"],
    ...allOf(["skillset/streams", "streams/doubles"]),
  },
  {
    id: "quads",
    label: "quads",
    patterns: ["\\bquads\\b", "\\bquad streams?\\b"],
    ...allOf(["skillset/streams", "streams/quads"]),
  },
  {
    id: "speed",
    label: "speed",
    patterns: [
      "\\bspeed maps?\\b",
      "\\bspeed streams?\\b",
      "\\bspeedstreams?\\b",
      "\\bspeed heavy\\b",
      "\\bspeed focused\\b",
      "\\bhigh bpm\\b",
      "\\bfast streams?\\b",
      "\\bfast tapping\\b",
      "(?<!scroll )\\bspeed(?:y)?\\b",
    ],
    ...allOf(["skillset/streams", "streams/speed"]),
  },
  {
    id: "streams",
    label: "streams",
    patterns: ["\\bstreams?\\b", "\\bstreamy\\b", "\\bstream focused\\b"],
    ...allOf(["skillset/streams"]),
  },

  // ----- Reading -----
  {
    id: "overlap-reading",
    label: "overlap reading",
    patterns: ["\\boverlap reading\\b", "\\breading overlaps?\\b", "\\boverlaps?\\b"],
    ...inModes({ osu: { descriptors: ["skillset/reading", "reading/overlaps"] } }),
    unsupportedMessage: "Overlap-reading is an osu!standard descriptor.",
  },
  {
    id: "visually-dense",
    label: "visually dense",
    patterns: ["\\bvisually dense\\b", "\\bvisual density\\b", "\\bdense reading\\b"],
    ...inModes({
      osu: { descriptors: ["skillset/reading", "reading/visually dense"] },
      taiko: { descriptors: ["skillset/reading"] },
      catch: { descriptors: ["skillset/reading"] },
      mania: { descriptors: ["skillset/reading"] },
    }),
  },
  {
    id: "perfect-stacks",
    label: "perfect stacks",
    patterns: ["\\bperfect stacks?\\b", "\\bstacks?\\b", "\\blow stack leniency\\b"],
    ...inModes({ osu: { descriptors: ["skillset/reading", "reading/perfect stacks"] } }),
    unsupportedMessage: "Perfect stacks are an osu!standard reading descriptor.",
  },
  {
    id: "reading",
    label: "reading",
    patterns: ["\\breading\\b", "\\breadable\\b"],
    ...allOf(["skillset/reading"]),
  },

  // ----- Precision and alt -----
  {
    id: "precision",
    label: "precision",
    patterns: ["\\bprecision\\b", "\\bsmall circles?\\b", "\\btiny circles?\\b", "\\bhigh cs\\b"],
    ...inModes({
      osu: { descriptors: ["skillset/precision"] },
      catch: { descriptors: ["skillset/precision"] },
    }),
    unsupportedMessage: "Precision/small-circle descriptors are available for osu!standard and osu!catch.",
  },
  {
    id: "alt",
    label: "alt",
    patterns: ["\\balt\\b", "\\balternating\\b", "\\balt style\\b"],
    ...inModes({ osu: { descriptors: ["skillset/alt"] } }),
    unsupportedMessage: "Alt maps are an osu!standard descriptor.",
  },

  // ----- Sliders / SV -----
  {
    id: "low-sv",
    label: "low SV",
    patterns: ["\\blow sv\\b", "\\blow slider velocity\\b", "\\bslow sv\\b", "\\bslow sliders?\\b"],
    ...allOf(["sliders/low sv"]),
  },
  {
    id: "high-sv",
    label: "high SV",
    patterns: ["\\bhigh sv\\b", "\\bhigh slider velocity\\b", "\\bfast sliders?\\b", "\\bhigh slider speed\\b"],
    ...allOf(["sliders/high sv"]),
  },
  {
    id: "complex-sv",
    label: "complex SV",
    patterns: ["\\bcomplex sv\\b", "\\bvariable sv\\b", "\\bsv changes?\\b", "\\bsv gimmicks?\\b", "\\bchaotic sv\\b", "\\bdynamic sv\\b"],
    ...inModes({
      osu: { descriptors: ["sliders/complex sv"] },
      taiko: { descriptors: ["sliders/complex sv"] },
      mania: { descriptors: ["sliders/complex sv"] },
    }),
    unsupportedMessage: "Complex-SV descriptors are not available for osu!catch.",
  },
  {
    id: "complex-slidershapes",
    label: "complex slider shapes",
    patterns: [
      "\\bcomplex slider ?shapes?\\b",
      "\\bslider ?shapes?\\b",
      "\\bfancy sliders?\\b",
      "\\bcreative sliders?\\b",
      "\\bcustom slider ?shapes?\\b",
    ],
    ...inModes({ osu: { descriptors: ["sliders/complex slidershapes"] } }),
    unsupportedMessage: "Complex slider shapes are an osu!standard descriptor.",
  },

  // ----- Visual and expression descriptors -----
  {
    id: "clean",
    label: "clean",
    patterns: ["\\bclean\\b", "\\bneat\\b", "\\btidy\\b", "\\bpolished\\b", "\\buncluttered\\b"],
    ...inModes({ osu: { descriptors: ["style/clean"] } }),
    unsupportedMessage: "The clean visual style descriptor is osu!standard-specific.",
  },
  {
    id: "geometric",
    label: "geometric",
    patterns: ["\\bgeometric\\b", "\\bgeometry\\b"],
    ...inModes({ osu: { descriptors: ["style/geometric"] } }),
    unsupportedMessage: "Geometric style is an osu!standard descriptor.",
  },
  {
    id: "symmetrical",
    label: "symmetrical",
    patterns: ["\\bsymmetrical\\b", "\\bsymmetric\\b", "\\bsymmetry\\b"],
    ...inModes({ osu: { descriptors: ["style/symmetrical"] } }),
    unsupportedMessage: "Symmetrical style is an osu!standard descriptor.",
  },
  {
    id: "grid-snap",
    label: "grid snap",
    patterns: ["\\bgrid ?snap(?:ped)?\\b"],
    ...inModes({ osu: { descriptors: ["style/grid snap"] } }),
    unsupportedMessage: "Grid snap is an osu!standard descriptor.",
  },
  {
    id: "hexgrid",
    label: "hexgrid",
    patterns: ["\\bhex ?grid\\b", "\\bhexgrid\\b", "\\bhexagonal grid\\b"],
    ...inModes({ osu: { descriptors: ["style/hexgrid"] } }),
    unsupportedMessage: "Hexgrid is an osu!standard descriptor.",
  },
  {
    id: "distance-snap",
    label: "distance snap",
    patterns: ["\\bdistance snap(?:ped)?\\b"],
    ...inModes({ osu: { descriptors: ["style/distance snap"] } }),
    unsupportedMessage: "Distance snap is an osu!standard descriptor.",
  },
  {
    id: "freeform-style",
    label: "freeform",
    patterns: ["\\bfree ?form\\b", "\\bunstructured\\b", "\\bloose structure\\b"],
    ...inModes({ osu: { descriptors: ["style/freeform"] } }),
    unsupportedMessage: "Freeform visual style is an osu!standard descriptor.",
  },
  {
    id: "messy",
    label: "messy",
    patterns: ["\\bmessy\\b", "\\bmessily\\b", "\\bdisorgani[sz]ed\\b"],
    ...inModes({ osu: { descriptors: ["style/messy"] } }),
    unsupportedMessage: "Messy visual style is an osu!standard descriptor.",
  },
  {
    id: "chaotic",
    label: "chaotic",
    patterns: ["\\bchaotic\\b", "\\bchaos\\b"],
    ...inModes({ osu: { descriptors: ["expression/chaotic"] } }),
    unsupportedMessage: "Chaotic expression is an osu!standard descriptor.",
  },
  {
    id: "avant-garde",
    label: "avant-garde",
    patterns: ["\\bavant garde\\b", "\\bexperimental\\b", "\\bboundary pushing\\b"],
    ...allOf(["style/avant-garde"]),
  },
  {
    id: "minimalist",
    label: "minimalist",
    patterns: ["\\bminimalist\\b", "\\bminimal\\b"],
    ...inModes(
      {
        osu: { descriptors: ["style/clean", "expression/simple"] },
      },
      { descriptors: ["expression/simple"] },
    ),
  },
  {
    id: "playfield-usage",
    label: "playfield usage",
    patterns: ["\\bplayfield usage\\b", "\\bplayfield use\\b", "\\buse the playfield\\b"],
    ...inModes({ osu: { descriptors: ["expression/playfield usage"] } }),
    unsupportedMessage: "Playfield-usage expression is an osu!standard descriptor.",
  },
  {
    id: "circle-only",
    label: "circle only",
    patterns: ["\\bcircles only\\b", "\\bcircle only\\b", "\\bonly circles\\b"],
    ...inModes({ osu: { descriptors: ["gimmick/circle only"] } }),
    unsupportedMessage: "Circle-only maps are an osu!standard descriptor.",
  },
  {
    id: "slider-only",
    label: "slider only",
    patterns: ["\\bsliders only\\b", "\\bslider only\\b", "\\bonly sliders\\b"],
    ...inModes({ osu: { descriptors: ["gimmick/slider only"] } }),
    unsupportedMessage: "Slider-only maps are an osu!standard descriptor.",
  },
  {
    id: "ninja-spinners",
    label: "ninja spinners",
    patterns: ["\\bninja spinners?\\b", "\\bshort spinners?\\b"],
    ...inModes({ osu: { descriptors: ["gimmick/ninja spinners"] } }),
    unsupportedMessage: "Ninja spinners are an osu!standard descriptor.",
  },
  {
    id: "aspire",
    label: "aspire",
    patterns: ["\\baspire\\b"],
    ...inModes({ osu: { descriptors: ["gimmick/aspire"] } }),
    unsupportedMessage: "Aspire is an osu!standard descriptor.",
  },
  {
    id: "playfield-constraint",
    label: "playfield constraint",
    patterns: ["\\bplayfield constraint\\b", "\\brestricted playfield\\b"],
    ...inModes({ osu: { descriptors: ["gimmick/playfield constraint"] } }),
    unsupportedMessage: "Playfield constraint is an osu!standard descriptor.",
  },
  {
    id: "simple",
    label: "simple",
    patterns: ["\\bsimple\\b", "\\bstraightforward\\b", "\\baccessible\\b", "\\bbeginner friendly\\b"],
    ...allOf(["expression/simple"]),
  },
  {
    id: "repetition",
    label: "repetitive",
    patterns: ["\\brepetit(?:ive|ion)\\b", "\\bconsistent patterns?\\b"],
    ...allOf(["expression/repetition"]),
  },
  {
    id: "progression",
    label: "progression",
    patterns: ["\\bprogression(?:al)?\\b", "\\bbuilds? up\\b", "\\bbuilding up\\b", "\\bescalat(?:ing|es)\\b"],
    ...allOf(["expression/progression"]),
  },
  {
    id: "high-contrast",
    label: "high contrast",
    patterns: ["\\bhigh contrast\\b", "\\bdynamic\\b", "\\bflashy\\b", "\\bcontrasty\\b"],
    ...allOf(["expression/high contrast"]),
  },
  {
    id: "difficulty-spike",
    label: "difficulty spike",
    patterns: ["\\bdifficulty spikes?\\b", "\\bspike(?:s|y)?\\b", "\\bdifficulty jump\\b"],
    ...allOf(["expression/difficulty spike"]),
  },
  {
    id: "inspo",
    label: "inspo",
    patterns: ["\\binspo\\b", "\\binspired\\b", "\\binspiration\\b"],
    ...allOf(["expression/inspo"]),
  },
  {
    id: "conceptual",
    label: "conceptual",
    patterns: ["\\bconceptual\\b", "\\bartsy\\b", "\\bconcept map\\b", "\\bconcept\\b"],
    ...allOf(["expression/conceptual"]),
  },
  {
    id: "gimmick",
    label: "gimmick",
    patterns: ["\\bgimmick(?:y|s)?\\b"],
    ...allOf(["skillset/gimmick"]),
  },
  {
    id: "memory",
    label: "memory",
    patterns: ["\\bmemory(?: map)?\\b", "\\bmemorization\\b", "\\bmemorize\\b"],
    ...allOf(["gimmick/memory"]),
  },
  {
    id: "2b",
    label: "2B",
    patterns: ["\\b2b\\b", "\\btwo b\\b"],
    ...allOf(["gimmick/2B"]),
  },
];

const STOPWORDS = new Set([
  "a","an","the","map","maps","mapping","mapped","beatmap","beatmaps","diff","diffs","difficulty","difficulties",
  "chart","charts","style","styled","styles","feel","feels","feeling","vibe","vibes","like","kind","sort","type",
  "with","without","and","or","plus","of","for","in","on","at","to","that","this","it","its","is","are","be","being",
  "as","by","from","into","onto","about","around","mostly","mainly","very","really","quite","super","some","any",
  "lots","lot","bit","more","less","most","too","also","then","than","when","where","but","however","just","only",
  "please","make","build","create","generate","give","want","need","would","could","should","can","me","my","our",
  "your","us","i","we","you","osu","song","songs","music","track","audio","playable","fun","good","great","cool",
  "nice","sick","awesome","no","not","never","avoid","avoiding","exclude","excluding","dont","do","skip","skipping",
  "ignore","ignoring","while","whereas","one","ones","using","use","used","based","focused","focus","heavy","stuff",
  "thing","things","that's","thats","get","got","have","has","had","will","bit","little","into","over","under","up",
  "taiko","mania","catch","ctb","fruits","standard","std","many","much","all","few","less","fewer","reduce",
  "reducing",
]);

/** Mode words inside a style phrase act as hints when no explicit mode argument is supplied. */
function detectModeHints(normalized: string): Mode[] {
  const hints = new Set<Mode>();
  if (/\btaiko\b/.test(normalized)) hints.add("taiko");
  if (/\bmania\b/.test(normalized)) hints.add("mania");
  if (/\b(?:catch|ctb|fruits)\b/.test(normalized)) hints.add("catch");
  if (/\b(?:standard|std)\b/.test(normalized)) hints.add("osu");
  return [...hints];
}

const UNSUPPORTED_FEATURES: Array<{ id: string; label: string; pattern: string; message: string }> = [
  {
    id: "storyboard",
    label: "storyboard",
    pattern: "\\bstoryboards?\\b",
    message: "Mapperatorinator cannot generate storyboards.",
  },
  {
    id: "custom-skin",
    label: "custom skin",
    pattern: "\\bcustom skins?\\b|\\bskins?\\b",
    message: "Mapperatorinator does not create or bundle custom skins.",
  },
  {
    id: "video",
    label: "background video",
    pattern: "\\bbackground videos?\\b|\\bvideo background\\b|\\bmusic videos?\\b|\\bvideo map\\b|\\bwith (?:a )?video\\b|\\bmv\\b",
    message: "Mapperatorinator does not create or map a background video.",
  },
  {
    id: "combo-colours",
    label: "combo colours",
    pattern: "\\bcombo colou?rs?\\b|\\bcolou?rhax\\b",
    message: "Mapperatorinator does not generate colourhax or combo-colour scripts.",
  },
  {
    id: "keysounds",
    label: "keysounds",
    pattern: "\\bkey ?sounds?\\b|\\bpitched hitsounds?\\b",
    message: "Mapperatorinator cannot generate pitched keysounds.",
  },
  {
    id: "custom-hitsounds",
    label: "custom hitsound samples",
    pattern: "\\bcustom hitsounds?\\b|\\bhitsound samples?\\b",
    message: "Mapperatorinator adds generated hitsounds, not custom hitsound samples.",
  },
  {
    id: "collab",
    label: "collab",
    pattern: "\\bcol+labs?\\b|\\bcollaborations?\\b|\\bmulti mapper\\b",
    message: "Mapperatorinator generates a single-difficulty map, not collab difficulties.",
  },
  {
    id: "multi-song",
    label: "multi-song medley",
    pattern: "\\bmulti song\\b|\\bsong medley\\b|\\bmedley\\b|\\bmashup\\b|\\bcompilation\\b",
    message: "Mapperatorinator generates a map for one audio file, not multi-song compilations.",
  },
  {
    id: "contest-context",
    label: "contest/custom-song context",
    pattern: "\\bmapping contests?\\b|\\btournament custom\\b|\\bcustom songs?\\b",
    message: "Mapping contest, tournament-custom and custom-song tags describe context; they cannot make the generator create those assets.",
  },
];

const CONFLICT_PAIRS: Array<{ a: string; b: string; message: string }> = [
  { a: "sliders/low sv", b: "sliders/high sv", message: "Cannot request both low SV and high SV." },
  { a: "style/clean", b: "style/messy", message: "Clean and messy visual styles conflict." },
  { a: "style/grid snap", b: "style/hexgrid", message: "Grid snap and hexgrid are incompatible placement styles." },
  { a: "style/grid snap", b: "style/freeform", message: "Grid snap and freeform visual structure conflict." },
  { a: "style/hexgrid", b: "style/freeform", message: "Hexgrid and freeform visual structure conflict." },
  { a: "gimmick/circle only", b: "gimmick/slider only", message: "Circle-only and slider-only maps are mutually exclusive." },
  { a: "gimmick/circle only", b: "tech/slider tech", message: "Circle-only maps cannot focus on slider tech." },
  { a: "gimmick/circle only", b: "sliders/complex slidershapes", message: "Circle-only maps have no slider shapes to design." },
  { a: "tech/hyperwalks", b: "gimmick/no hyperdashes", message: "Hyperwalks require hyperdashes, which conflicts with no hyperdashes." },
  { a: "expression/simple", b: "expression/chaotic", message: "Simple and chaotic expression conflict." },
];

const PARENT_IMPLIES: Record<string, string> = {};
for (const name of getCatalog().map((tag) => tag.name)) {
  if (name.startsWith("jumps/")) PARENT_IMPLIES[name] = "skillset/jumps";
  else if (name.startsWith("streams/")) PARENT_IMPLIES[name] = "skillset/streams";
  else if (name.startsWith("tech/")) PARENT_IMPLIES[name] = "skillset/tech";
  else if (name.startsWith("reading/")) PARENT_IMPLIES[name] = "skillset/reading";
}

interface RawMatch {
  concept: Concept;
  term: string;
  negated: boolean;
  segment: number;
  index: number;
  order: number;
}

function compile(source: string): RegExp {
  return new RegExp(source, "gi");
}

export function normalizeStyleQuery(query: string): string {
  return query
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[–—−]/g, "-")
    .replace(/-/g, " ")
    .replace(/&/g, " and ")
    .replace(/\s+/g, " ")
    .trim();
}

interface Segment {
  text: string;
  negIndex: number | undefined;
}

function buildSegments(normalized: string): Segment[] {
  const parts = normalized
    .split(/(?:[,;.!?():[\]{}]|\b(?:but|however|while|whereas)\b)/i)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.map((text) => {
    const match = /\b(?:no|without|avoid|avoiding|not|never|exclude|excluding|dont|do not|skip|skipping|ignore|ignoring|less|fewer|reduce|reducing)\b/i.exec(text);
    return { text, negIndex: match ? match.index : undefined };
  });
}

function overlaps(spans: Array<[number, number]>, start: number, end: number): boolean {
  return spans.some(([s, e]) => start < e && end > s);
}

function mappingFor(concept: Concept, mode: Mode): DescriptorAlternative | undefined {
  return concept.mapping?.[mode] ?? concept.mapping?.default;
}

function ambiguityFor(concept: Concept, mode: Mode, modeKnown: boolean): StyleCandidate[] | undefined {
  if (!concept.ambiguous) return undefined;
  if (concept.ambiguous[mode]) return concept.ambiguous[mode];
  if (!concept.ambiguous.default) return undefined;
  if (!modeKnown) return concept.ambiguous.default;
  // With a known mode (explicit or inferred), a mode-specific mapping wins over generic ambiguity.
  if (mappingFor(concept, mode)) return undefined;
  const filtered = concept.ambiguous.default.filter((candidate) => candidate.modes.includes(mode));
  return filtered.length ? filtered : undefined;
}

export function detectDescriptorConflicts(positive: string[], negative: string[]): StyleConflict[] {
  return detectConflicts(positive, negative);
}

function detectConflicts(positive: string[], negative: string[]): StyleConflict[] {
  const pos = new Set(positive);
  const neg = new Set(negative);
  const conflicts: StyleConflict[] = [];

  for (const name of pos) {
    if (neg.has(name)) {
      conflicts.push({ message: `"${name}" is both requested and avoided.`, descriptors: [name] });
    }
  }
  for (const [child, parent] of Object.entries(PARENT_IMPLIES)) {
    if (pos.has(child) && neg.has(parent)) {
      conflicts.push({
        message: `"${child}" is a kind of "${parent}", but "${parent}" is being avoided.`,
        descriptors: [child, parent],
      });
    }
  }
  for (const pair of CONFLICT_PAIRS) {
    const posPair = pos.has(pair.a) && pos.has(pair.b);
    const mixed1 = pos.has(pair.a) && neg.has(pair.b);
    const mixed2 = pos.has(pair.b) && neg.has(pair.a);
    if (posPair || mixed1 || mixed2) {
      conflicts.push({ message: pair.message, descriptors: [pair.a, pair.b] });
    }
  }
  return conflicts;
}

function autoInferableSet(): Set<string> {
  const out = new Set<string>();
  for (const concept of CONCEPTS) {
    if (!concept.mapping) continue;
    for (const alt of Object.values(concept.mapping)) {
      for (const name of alt.descriptors) out.add(name);
    }
  }
  return out;
}

export function getAutoInferableDescriptors(): Set<string> {
  return autoInferableSet();
}

export function buildCatalogView(mode: Mode): CatalogEntry[] {
  const auto = autoInferableSet();
  const order = { "gameplay-style": 0, "song-or-context": 1, "not-generated": 2 } as const;
  return catalogForMode(mode)
    .map((info) => ({
      ...info,
      capability: descriptorCapability(info.name),
      autoInferable: auto.has(info.name),
    }))
    .sort(
      (a, b) =>
        order[a.capability] - order[b.capability] ||
        a.group.localeCompare(b.group) ||
        a.label.localeCompare(b.label),
    );
}

const CANDIDATE_SYNONYMS: Record<string, string[]> = {
  fast: ["speed", "high bpm"],
  quick: ["speed"],
  speedy: ["speed"],
  slow: ["low sv", "clean"],
  technical: ["tech"],
  tricky: ["tech", "finger control", "complex snap"],
  aim: ["jumps", "wide", "sharp", "flow aim"],
  jumpy: ["jumps"],
  stamina: ["stamina"],
  dense: ["visually dense", "density"],
  long: ["long notes", "longjack"],
  notes: ["long notes"],
  ln: ["long notes", "ln"],
  rice: ["rice"],
  jack: ["jack"],
  jacks: ["jack"],
  chord: ["chord"],
  release: ["release"],
  clean: ["clean"],
  cozy: ["simple", "clean"],
  relaxed: ["simple", "low sv"],
  chill: ["simple", "low sv"],
  easy: ["simple"],
  hard: ["tech", "precision"],
  flashy: ["high contrast"],
  dynamic: ["high contrast"],
  repetitive: ["repetition"],
  consistent: ["repetition"],
  vocal: ["vocal"],
  vocals: ["vocal"],
  precise: ["precision"],
  accuracy: ["precision"],
};

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9+ ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function searchCandidates(
  query: string,
  mode: Mode,
  selected: Set<string>,
  limit = 8,
): DescriptorRef[] {
  const queryTokens = tokenizeWords(normalizeStyleQuery(query)).filter((t) => t.length > 1 && !STOPWORDS.has(t));
  if (!queryTokens.length) return [];
  const expanded = new Map<string, number>();
  for (const token of queryTokens) {
    expanded.set(token, (expanded.get(token) ?? 0) + 1);
    for (const synonym of CANDIDATE_SYNONYMS[token] ?? []) {
      for (const piece of synonym.split(/\s+/)) {
        expanded.set(piece, (expanded.get(piece) ?? 0) + 0.75);
      }
    }
  }

  const scored: Array<{ info: DescriptorInfo; score: number }> = [];
  for (const info of catalogForMode(mode)) {
    if (selected.has(info.name)) continue;
    const capability = descriptorCapability(info.name);
    if (capability !== "gameplay-style") continue;

    const labelTokens = new Set(tokenizeWords(info.label));
    const nameTokens = new Set(tokenizeWords(info.name));
    const groupTokens = new Set(tokenizeWords(info.group));
    const descTokens = new Set(tokenizeWords(describeSearchText(info, mode)));
    const descText = describeSearchText(info, mode).toLowerCase();

    let score = 0;
    for (const [token, weight] of expanded) {
      if (token.length < 2) continue;
      if (labelTokens.has(token)) score += 6 * weight;
      else if (nameTokens.has(token) || groupTokens.has(token)) score += 4 * weight;
      else if (descTokens.has(token)) score += 3 * weight;
      else if (token.length >= 4 && descText.includes(token)) score += 1.5 * weight;
    }
    if (score > 0) scored.push({ info, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.info.name.localeCompare(b.info.name))
    .slice(0, limit)
    .map(({ info }) => toDescriptorRef(info, mode));
}

function describeSearchText(info: DescriptorInfo, mode: Mode): string {
  const parts = new Set<string>();
  parts.add(info.description);
  parts.add(info.descriptions[mode] ?? "");
  for (const desc of Object.values(info.descriptions)) if (desc) parts.add(desc);
  return [...parts].filter(Boolean).join(" ");
}

export interface ResolveStyleOptions {
  mode?: Mode;
  /** Mode used when neither `mode` nor the style terms determine one (e.g. a profile's default mode). */
  defaultMode?: Mode;
  includeCatalog?: boolean;
  includeCandidates?: boolean;
}

export function describeStyle(queryInput: string | undefined, options: ResolveStyleOptions = {}): StyleDescribeResult {
  const query = typeof queryInput === "string" ? queryInput.trim() : "";
  const normalized = normalizeStyleQuery(query);
  const segments = query ? buildSegments(normalized) : [];
  const explicitMode = options.mode;

  const rawMatches: RawMatch[] = [];
  const unsupported: StyleUnsupported[] = [];
  const consumedPerSegment: Array<Array<[number, number]>> = segments.map(() => []);
  const unconsumedTokens: string[] = [];

  let orderCounter = 0;

  segments.forEach((segment, segmentIndex) => {
    const spans = consumedPerSegment[segmentIndex];
    const localMatches: RawMatch[] = [];

    for (const concept of CONCEPTS) {
      for (const pattern of concept.patterns) {
        const regex = compile(pattern);
        let match: RegExpExecArray | null;
        while ((match = regex.exec(segment.text)) !== null) {
          const start = match.index;
          const end = start + match[0].length;
          if (end <= start) {
            regex.lastIndex += 1;
            continue;
          }
          if (overlaps(spans, start, end)) continue;
          const negated =
            !concept.ignoreNegation && segment.negIndex !== undefined && start >= segment.negIndex;
          spans.push([start, end]);
          localMatches.push({
            concept,
            term: match[0].replace(/\s+/g, " ").trim(),
            negated,
            segment: segmentIndex,
            index: start,
            order: orderCounter++,
          });
        }
      }
    }

    for (const feature of UNSUPPORTED_FEATURES) {
      const regex = compile(feature.pattern);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(segment.text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (overlaps(spans, start, end)) continue;
        const negated = segment.negIndex !== undefined && start >= segment.negIndex;
        spans.push([start, end]);
        if (!negated) {
          unsupported.push({
            term: feature.label,
            message: feature.message,
          });
        }
      }
    }

    // Any remaining words become unresolved terms for the caller/agent to interpret.
    const tokenRegex = /[a-z0-9]+(?:\+[a-z0-9]+)?/gi;
    let tokenMatch: RegExpExecArray | null;
    while ((tokenMatch = tokenRegex.exec(segment.text)) !== null) {
      const start = tokenMatch.index;
      const end = start + tokenMatch[0].length;
      if (overlaps(spans, start, end)) continue;
      const token = tokenMatch[0].toLowerCase();
      if (token.length < 2 || STOPWORDS.has(token)) continue;
      if (!unconsumedTokens.includes(token)) unconsumedTokens.push(token);
    }

    rawMatches.push(...localMatches);
  });

  rawMatches.sort((a, b) => a.segment - b.segment || a.index - b.index || a.order - b.order);

  // Resolve mode: explicit > inferred from mode words / positive concepts > default mode.
  const inferredModes = new Set<Mode>();
  for (const hint of detectModeHints(normalized)) inferredModes.add(hint);
  for (const match of rawMatches) {
    if (!match.negated && match.concept.inferMode) inferredModes.add(match.concept.inferMode);
  }
  let mode: Mode = explicitMode ?? options.defaultMode ?? "osu";
  let modeInferred = false;
  const modeExplicit = explicitMode !== undefined;
  const ambiguous: StyleAmbiguity[] = [];
  if (!explicitMode && inferredModes.size === 1) {
    mode = [...inferredModes][0];
    modeInferred = true;
  } else if (!explicitMode && inferredModes.size > 1) {
    const modes = [...inferredModes];
    ambiguous.push({
      term: "mode",
      message: `Style terms point to different game modes (${modes.join(", ")}). Specify a mode.`,
      candidates: modes.map((m) => ({ label: m, modes: [m] })),
    });
  }

  const positiveRefs: DescriptorRef[] = [];
  const negativeRefs: DescriptorRef[] = [];
  const appliedControls: Array<{ index: number; controls: StyleControlSuggestions }> = [];
  const addDescriptor = (list: DescriptorRef[], name: string, source: string) => {
    const info = getDescriptor(name);
    if (!info) return;
    if (!info.modes.includes(mode)) return;
    if (list.some((existing) => existing.name === info.name)) return;
    list.push(toDescriptorRef(info, mode, "inferred", source));
  };

  for (const match of rawMatches) {
    const { concept } = match;
    if (concept.kind === "control") {
      const controls = match.negated ? concept.control?.negative : concept.control?.positive;
      if (controls) appliedControls.push({ index: match.order, controls });
      continue;
    }

    const candidates = ambiguityFor(concept, mode, modeExplicit || modeInferred);
    if (candidates && !match.negated) {
      if (!ambiguous.some((entry) => entry.term === concept.label)) {
        ambiguous.push({
          term: concept.label,
          message: `"${concept.label}" has more than one fitting interpretation for ${mode}. Choose one.`,
          candidates,
        });
      }
      continue;
    }

    const mapping = mappingFor(concept, mode);
    if (!mapping) {
      if (match.negated) continue;
      if (explicitMode) {
        unsupported.push({
          term: concept.label,
          message:
            concept.unsupportedMessage ??
            `"${concept.label}" is not a valid descriptor concept for ${mode}.`,
          alternatives: concept.alternatives,
        });
      } else {
        unsupported.push({
          term: concept.label,
          message:
            concept.unsupportedMessage ??
            `"${concept.label}" is not a valid descriptor concept for ${mode}.`,
          alternatives: concept.alternatives,
        });
      }
      continue;
    }

    const list = match.negated ? negativeRefs : positiveRefs;
    for (const name of mapping.descriptors) addDescriptor(list, name, concept.label);
    if (!match.negated && mapping.controls) {
      appliedControls.push({ index: match.order, controls: mapping.controls });
    }
  }

  appliedControls.sort((a, b) => a.index - b.index);
  const suggestedControls: StyleControlSuggestions = {};
  for (const item of appliedControls) {
    Object.assign(suggestedControls, item.controls);
  }

  const conflicts = detectConflicts(
    positiveRefs.map((ref) => ref.name),
    negativeRefs.map((ref) => ref.name),
  );

  const selected = new Set([...positiveRefs, ...negativeRefs].map((ref) => ref.name));
  const candidates =
    options.includeCandidates !== false && query
      ? searchCandidates(query, mode, selected)
      : [];

  const messageParts: string[] = [];
  if (!query) {
    messageParts.push(`Listing ${buildCatalogView(mode).length} valid descriptors for ${mode}.`);
  } else {
    if (!positiveRefs.length && !negativeRefs.length) messageParts.push("No descriptors were resolved.");
    if (unsupported.length) messageParts.push(`Unsupported requests: ${unsupported.map((u) => u.term).join(", ")}.`);
    if (ambiguous.length) messageParts.push(`Ambiguous terms: ${ambiguous.map((a) => a.term).join(", ")}.`);
    if (unconsumedTokens.length) messageParts.push(`Unresolved terms: ${unconsumedTokens.join(", ")}.`);
  }

  const result: StyleDescribeResult = {
    query,
    queryProvided: Boolean(query),
    mode,
    explicitMode,
    explicitModeRequested: modeExplicit,
    modeExplicit: modeExplicit,
    modeInferred,
    descriptors: positiveRefs,
    negativeDescriptors: negativeRefs,
    suggestedControls,
    ambiguous,
    unresolved: unconsumedTokens,
    unsupported,
    conflicts,
    candidates,
    message: messageParts.join(" ") || undefined,
  };

  if (!query || options.includeCatalog) {
    result.catalog = buildCatalogView(mode);
  }
  return result;
}

export interface RawStyleValidation {
  resolution: StyleResolution;
  errors: string[];
}

/**
 * Resolve a raw style phrase for use during generation. Unlike the exploratory describe tool,
 * any ambiguous, unresolved, unsupported or conflicting request is a hard error.
 */
export function resolveStyleForGeneration(query: string, mode?: Mode, defaultMode?: Mode): RawStyleValidation {
  const described = describeStyle(query, { mode, defaultMode, includeCandidates: true });
  const errors: string[] = [];

  if (described.ambiguous.length) {
    for (const entry of described.ambiguous) {
      const options = entry.candidates
        .map((c) => `${c.label}${c.descriptors ? ` (${c.descriptors.join(", ")})` : ""}`)
        .join("; ");
      errors.push(`${entry.message}${options ? ` Options: ${options}.` : ""}`);
    }
  }
  if (described.unresolved.length) {
    errors.push(
      `Unresolved style term(s): ${described.unresolved.join(", ")}. ` +
        `Use osu_describe_style to inspect candidates, then pass explicit descriptors or remove those words from the style phrase.`,
    );
  }
  if (described.unsupported.length) {
    for (const item of described.unsupported) {
      errors.push(item.message + (item.alternatives?.length ? ` ${item.alternatives.join(" ")}` : ""));
    }
  }
  if (described.conflicts.length) {
    for (const conflict of described.conflicts) errors.push(conflict.message);
  }
  if (!described.descriptors.length && !described.negativeDescriptors.length && !Object.keys(described.suggestedControls).length) {
    errors.push("The style phrase did not resolve to any applicable descriptors or controls.");
  }

  const resolution: StyleResolution = {
    query: described.query,
    mode: described.mode,
    modeExplicit: described.modeExplicit,
    modeInferred: described.modeInferred,
    descriptors: described.descriptors,
    negativeDescriptors: described.negativeDescriptors,
    suggestedControls: described.suggestedControls,
    ambiguous: described.ambiguous,
    unresolved: described.unresolved,
    unsupported: described.unsupported,
    conflicts: described.conflicts,
    candidates: described.candidates,
  };
  return { resolution, errors };
}

/** For tests and documentation: all canonical descriptor names the auto lexicon can emit. */
export function getAutoInferableNames(): string[] {
  return [...autoInferableSet()].sort();
}

/** For tests: verify every auto-emitted descriptor exists and is mode-valid. */
export function collectMappingViolations(): string[] {
  const violations: string[] = [];
  for (const concept of CONCEPTS) {
    if (!concept.mapping) continue;
    for (const [modeKey, alt] of Object.entries(concept.mapping)) {
      for (const name of alt.descriptors) {
        const info = getDescriptor(name);
        if (!info) {
          violations.push(`${concept.id}/${modeKey}: unknown descriptor "${name}"`);
          continue;
        }
        if (modeKey === "default") {
          for (const mode of ALL) {
            if (!info.modes.includes(mode)) {
              violations.push(`${concept.id}/default: descriptor "${name}" is not valid for every default mode (missing ${mode})`);
            }
          }
        } else if (!info.modes.includes(modeKey as Mode)) {
          violations.push(`${concept.id}/${modeKey}: descriptor "${name}" is not valid for ${modeKey}`);
        }
      }
    }
  }
  for (const candidate of CONCEPTS.flatMap((c) => Object.values(c.ambiguous ?? {}).flat())) {
    for (const name of candidate.descriptors ?? []) {
      const info = getDescriptor(name);
      if (!info) violations.push(`ambiguous candidate: unknown descriptor "${name}"`);
      else if (!candidate.modes.some((m) => info.modes.includes(m))) {
        violations.push(`ambiguous candidate "${candidate.label}": descriptor "${name}" invalid for ${candidate.modes.join(",")}`);
      }
    }
  }
  for (const feature of UNSUPPORTED_FEATURES) {
    try {
      compile(feature.pattern);
    } catch (error) {
      violations.push(`unsupported feature ${feature.id}: invalid regex (${String(error)})`);
    }
  }
  for (const concept of CONCEPTS) {
    for (const pattern of concept.patterns) {
      try {
        compile(pattern);
      } catch (error) {
        violations.push(`concept ${concept.id}: invalid regex "${pattern}" (${String(error)})`);
      }
    }
  }
  return violations;
}

/** Search the catalog without resolving a style phrase (used for explicit-name help). */
export function searchDescriptorCatalog(query: string, mode: Mode): DescriptorRef[] {
  return searchCandidates(query, mode, new Set(), 12);
}

export function validateAutoInferableAgainstCatalog(): string[] {
  const errors: string[] = [];
  for (const name of autoInferableSet()) {
    const info = getDescriptor(name);
    if (!info) errors.push(`Auto lexicon references unknown descriptor "${name}".`);
  }
  return errors;
}

export { descriptorCapabilityWarning };
