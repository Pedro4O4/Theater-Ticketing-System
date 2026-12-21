'use client';
import React, { useState } from 'react';

interface ShowPosterProps {
  src: string | null;
  className?: string;
  priority?: boolean;
}

/** Event image that falls back to a velvet panel when there is no image or it fails to load. */
const ShowPoster: React.FC<ShowPosterProps> = ({ src, className = '', priority = false }) => {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return <div className={`hp-poster-fallback ${className}`} aria-hidden="true" />;
  }

  return (
    // Alt text is empty on purpose: the event title is always next to the image.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      className={className}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
};

export default ShowPoster;
