export type SavedAnswersState = 'saved' | 'unsaved' | 'unavailable';

export function portalLinkMessages(reason: string, answersState: SavedAnswersState | undefined) {
  const heading = reason === 'link_expired'
    ? 'This link has expired.'
    : reason === 'link_revoked'
      ? 'This link has been replaced or turned off.'
      : 'This link is not valid.';
  const answers = answersState === 'saved'
    ? 'Your answers so far are safe.'
    : answersState === 'unsaved'
      ? 'No answers were saved with this link.'
      : 'We could not confirm whether any answers were saved.';
  return { heading, answers };
}
