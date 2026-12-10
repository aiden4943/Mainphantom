import React from 'react';

export const SkeletonBox: React.FC<{ className?: string }> = ({ className = 'h-5 w-24' }) => (
  <div className={`animate-pulse rounded-lg bg-[#23232F] ${className}`} />
);

export const ListSkeleton: React.FC<{ rows?: number }> = ({ rows = 4 }) => (
  <div className="space-y-3">
    {Array.from({ length: rows }).map((_, i) => (
      <div
        key={i}
        className="rounded-2xl bg-[#14141B] border border-[#23232F] p-4 flex items-center gap-3"
      >
        <div className="w-10 h-10 rounded-full bg-[#23232F] animate-pulse shrink-0" />
        <div className="flex-1 space-y-2">
          <div className="h-4 w-1/3 rounded bg-[#23232F] animate-pulse" />
          <div className="h-3 w-2/3 rounded bg-[#1C1C26] animate-pulse" />
        </div>
        <div className="h-7 w-16 rounded-lg bg-[#23232F] animate-pulse shrink-0" />
      </div>
    ))}
  </div>
);
