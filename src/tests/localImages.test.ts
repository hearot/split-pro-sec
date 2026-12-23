import { toImageSrc } from '~/utils/imageUpload';

describe('local avatars', () => {
  it('resolves uploaded keys and bundled images on this host', () => {
    expect(toImageSrc('portrait.webp')).toBe('/api/files/portrait.webp');
    expect(toImageSrc('/icons/example.svg')).toBe('/icons/example.svg');
  });
  it.each([
    'https://images.example.test/photo.png',
    '//images.example.test/1',
    '/\\images.example.test/1',
  ])('falls back to the generated avatar for remote image %#', (url) => {
    expect(toImageSrc(url)).toBeUndefined();
  });
});
