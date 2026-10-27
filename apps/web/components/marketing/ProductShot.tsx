import { cn } from '@stoop/ui';
import Image from 'next/image';

/**
 * A screenshot of the real app, in whichever theme the visitor is using.
 *
 * Captured by `scripts/capture-product-shots.mjs` from the seeded app, never
 * drawn: the landing page shows exactly what someone gets.
 */
export function ProductShot({
  name,
  alt,
  width,
  height,
  priority = false,
  className,
  sizes,
}: {
  name: 'channel' | 'phone';
  alt: string;
  width: number;
  height: number;
  priority?: boolean;
  className?: string;
  sizes: string;
}) {
  const frame = cn(
    'overflow-hidden rounded-2xl border border-border-default bg-surface shadow-xl',
    className,
  );
  return (
    <>
      <Image
        alt={alt}
        className={cn('only-light h-auto w-full', frame)}
        height={height}
        priority={priority}
        sizes={sizes}
        src={`/product/${name}-light.png`}
        width={width}
      />
      <Image
        alt={alt}
        className={cn('only-dark h-auto w-full', frame)}
        height={height}
        sizes={sizes}
        src={`/product/${name}-dark.png`}
        width={width}
      />
    </>
  );
}
