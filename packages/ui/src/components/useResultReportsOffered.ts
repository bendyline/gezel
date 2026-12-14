import { resultReportsOffered } from '@bendyline/gezel';
import { useConfig } from '../data/use-api-read.js';

/**
 * Whether "Report this result" shows: in store builds and the phone apps,
 * whose store review asks for it, and anywhere in debug mode. Read from the
 * shared config cache, so turning debug mode on shows it without a reload.
 */
export function useResultReportsOffered(): boolean {
  return useConfig((config) => resultReportsOffered(config)) ?? false;
}
