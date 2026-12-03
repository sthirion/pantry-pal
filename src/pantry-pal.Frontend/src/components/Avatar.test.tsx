import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Avatar, initialOf } from './Avatar';

describe('initialOf', () => {
  it.each([
    ['sam', 'S'],
    ['  élodie', 'É'],
    ['\u{1F600} Smile', '\u{1F600}'],
    ['', '?'],
    ['   ', '?'],
  ])('turns %j into %j', (name, expected) => {
    expect(initialOf(name)).toBe(expected);
  });
});

describe('Avatar', () => {
  it('shows the initial and hides itself from assistive technology', () => {
    const { container } = render(<Avatar name="sam" />);

    expect(container.querySelector('.avatar')).toHaveTextContent('S');
    expect(container.querySelector('.avatar')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows a decorative image instead of the initial when given one', () => {
    const { container } = render(<Avatar name="Sam" imageUrl="/me.png" />);

    const image = container.querySelector('img');
    expect(image).toHaveAttribute('src', '/me.png');
    expect(image).toHaveAttribute('alt', '');
    expect(container.querySelector('.avatar')).not.toHaveTextContent('S');
  });

  it('falls back to the initial when the image fails to load', () => {
    const { container } = render(<Avatar name="Sam" imageUrl="/gone.png" />);

    fireEvent.error(container.querySelector('img')!);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.avatar')).toHaveTextContent('S');
  });
});
