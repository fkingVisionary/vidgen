import type { EraPolicy, ResearchLens, SourceType } from '@docengine/core';
import { matchesDomain } from './urls.ts';

/**
 * Domain knowledge used to steer search and to *hint* at a source's type.
 * The final SourceType is decided by the model after reading the page (a
 * university domain can host a student blog; a book page can be a review).
 */

export const SCHOLARLY_DOMAINS = [
  'jstor.org', 'cambridge.org', 'academic.oup.com', 'oup.com', 'tandfonline.com', 'sciencedirect.com',
  'link.springer.com', 'springer.com', 'onlinelibrary.wiley.com', 'journals.uchicago.edu', 'muse.jhu.edu',
  'nber.org', 'ssrn.com', 'aeaweb.org', 'econstor.eu', 'ideas.repec.org', 'journals.openedition.org', 'persee.fr',
  'bmgn-lchr.nl', 'tseg.nl', 'scholar.archive.org', 'eh.net', 'cepr.org', 'voxeu.org',
] as const;

export const BOOK_DOMAINS = [
  'books.google.com', 'press.uchicago.edu', 'press.princeton.edu', 'yalebooks.yale.edu', 'hup.harvard.edu',
  'global.oup.com', 'gutenberg.org', 'penguin.co.uk', 'penguinrandomhouse.com',
] as const;

export const ARCHIVE_DOMAINS = [
  'archive.org', 'hathitrust.org', 'dbnl.org', 'delpher.nl', 'kb.nl', 'rijksmuseum.nl', 'metmuseum.org',
  'britishmuseum.org', 'franshalsmuseum.nl', 'noord-hollandsarchief.nl', 'stadsarchief.amsterdam.nl',
  'archieven.nl', 'nationaalarchief.nl', 'loc.gov', 'bl.uk', 'europeana.eu', 'wellcomecollection.org',
  'getty.edu', 'si.edu', 'nga.gov', 'fitzmuseum.cam.ac.uk', 'rkd.nl', 'huygens.knaw.nl', 'resources.huygens.knaw.nl',
] as const;

export const REPUTABLE_SECONDARY_DOMAINS = [
  'economist.com', 'ft.com', 'nytimes.com', 'theguardian.com', 'bbc.com', 'bbc.co.uk', 'smithsonianmag.com',
  'historytoday.com', 'daily.jstor.org', 'publicdomainreview.org', 'newyorker.com', 'theatlantic.com', 'npr.org',
  'washingtonpost.com', 'wsj.com', 'bloomberg.com', 'atlasobscura.com', 'lrb.co.uk', 'nybooks.com', 'aeon.co',
] as const;

export const REFERENCE_DOMAINS = [
  'wikipedia.org', 'britannica.com', 'worldhistory.org', 'encyclopedia.com', 'investopedia.com', 'oxfordreference.com',
] as const;

/**
 * Never useful as historical evidence: social media, and document-sharing
 * sites (user uploads of unknown provenance, usually truncated previews).
 */
export const EXCLUDED_DOMAINS = [
  'instagram.com', 'facebook.com', 'tiktok.com', 'pinterest.com', 'x.com', 'twitter.com', 'reddit.com', 'quora.com',
  'youtube.com', 'linkedin.com', 'threads.net', 'snapchat.com',
  'scribd.com', 'studocu.com', 'coursehero.com', 'pdfcoffee.com', 'dokumen.pub',
] as const;

/** Domains search should favour (Tavily "prefer" mode: others still appear). */
export const PREFERRED_DOMAINS: readonly string[] = [...SCHOLARLY_DOMAINS, ...BOOK_DOMAINS, ...ARCHIVE_DOMAINS, ...REPUTABLE_SECONDARY_DOMAINS];

/** Economics scholarship and the financial press: favoured only where the channel researches economic history. */
export const ECONOMICS_DOMAINS: readonly string[] = [
  'nber.org', 'ssrn.com', 'aeaweb.org', 'econstor.eu', 'ideas.repec.org', 'tseg.nl', 'eh.net', 'cepr.org', 'voxeu.org',
  'economist.com', 'ft.com', 'wsj.com', 'bloomberg.com',
];

/** The wire services: journalism with editorial standards. */
const WIRE_DOMAINS: readonly string[] = ['apnews.com', 'reuters.com'];
/** Courts and prosecutors, regulators, accident and audit offices, space and health agencies: the official record. */
const OFFICIAL_RECORD_DOMAINS: readonly string[] = [
  'courtlistener.com', 'supremecourt.gov', 'uscourts.gov', 'justice.gov', 'sec.gov', 'ftc.gov',
  'ntsb.gov', 'gao.gov', 'nasa.gov', 'esa.int', 'who.int', 'cdc.gov', 'europa.eu', 'gov.uk',
];
/** The science journals. */
const SCIENCE_JOURNAL_DOMAINS: readonly string[] = [
  'nature.com', 'science.org', 'nejm.org', 'thelancet.com', 'bmj.com', 'pnas.org',
];

/**
 * Where the record of a recent story is kept (ERA-1): wire services, courts and prosecutors, regulators, accident and
 * audit offices, space and health agencies, and the science journals. Favoured only for a channel with an era policy.
 */
export const RECENT_RECORD_DOMAINS: readonly string[] = [
  ...WIRE_DOMAINS, ...OFFICIAL_RECORD_DOMAINS, ...SCIENCE_JOURNAL_DOMAINS,
];

/** History & Economics' own archives and journals (the Netherlands of the tulip years): not favoured for a channel with an era policy. */
export const DUTCH_GOLDEN_AGE_DOMAINS: readonly string[] = [
  'dbnl.org', 'delpher.nl', 'kb.nl', 'rijksmuseum.nl', 'franshalsmuseum.nl', 'noord-hollandsarchief.nl', 'stadsarchief.amsterdam.nl',
  'archieven.nl', 'nationaalarchief.nl', 'rkd.nl', 'huygens.knaw.nl', 'resources.huygens.knaw.nl', 'bmgn-lchr.nl', 'tseg.nl',
];

/**
 * The domains search favours for a channel's research lens: every preferred domain for economic history (as always),
 * none of the economics ones otherwise. A channel with a mixed or modern era policy (ERA-1) favours the record of
 * recent stories too, the financial press a modern business story needs, and not History & Economics' Dutch archives;
 * a historic policy, and no policy, keep the list as it always was.
 */
export function preferredDomains(lens: ResearchLens, era?: EraPolicy | null): readonly string[] {
  // History only keeps the list a channel without a policy has (its archives are where a historic story is).
  if (era && era.mix !== 'historic') return [...new Set([...PREFERRED_DOMAINS.filter((d) => !DUTCH_GOLDEN_AGE_DOMAINS.includes(d)), ...RECENT_RECORD_DOMAINS])];
  return lens === 'economic-history' ? PREFERRED_DOMAINS : PREFERRED_DOMAINS.filter((d) => !ECONOMICS_DOMAINS.includes(d));
}

const ACADEMIC_TLDS = /\.(edu|ac\.[a-z]{2}|edu\.[a-z]{2})$/;

/**
 * What a source probably is, from its domain alone; triage and the reader judge the page itself. KI-971: the record of
 * recent stories has its kinds too (a court's or an agency's site was hinted as a general web page).
 */
export function sourceTypeHint(domain: string): SourceType {
  if (matchesDomain(domain, SCHOLARLY_DOMAINS)) return 'ACADEMIC';
  if (matchesDomain(domain, ARCHIVE_DOMAINS)) return 'ARCHIVE';
  if (matchesDomain(domain, BOOK_DOMAINS)) return 'BOOK';
  if (matchesDomain(domain, REPUTABLE_SECONDARY_DOMAINS)) return 'REPUTABLE_SECONDARY';
  if (matchesDomain(domain, REFERENCE_DOMAINS)) return 'GENERAL_REFERENCE';
  if (matchesDomain(domain, OFFICIAL_RECORD_DOMAINS)) return 'PRIMARY';
  if (matchesDomain(domain, SCIENCE_JOURNAL_DOMAINS)) return 'ACADEMIC';
  if (matchesDomain(domain, WIRE_DOMAINS)) return 'REPUTABLE_SECONDARY';
  if (ACADEMIC_TLDS.test(domain)) return 'ARCHIVE'; // universities: refined by the model after reading
  return 'GENERAL_WEB';
}

export function isExcludedDomain(domain: string): boolean {
  return matchesDomain(domain, EXCLUDED_DOMAINS);
}
