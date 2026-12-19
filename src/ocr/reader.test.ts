import { describe, expect, it } from 'vitest';
import { tidyText } from './reader';

describe('tidyText', () => {
  it('trims line ends and collapses blank runs', () => {
    expect(tidyText('Title  \n\n\n\nline one \nline two\n\n')).toBe('Title\n\nline one\nline two');
  });
});
