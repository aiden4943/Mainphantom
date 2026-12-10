import React from 'react';
import { getInitials } from '../lib/format';

export const UserAvatar: React.FC<{
  src?: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
  color?: string;
}> = ({ src, name, size = 'md', color = '#23232F' }) => {
  const dim =
    size === 'sm' ? 'w-8 h-8 text-xs' : size === 'lg' ? 'w-14 h-14 text-base' : 'w-10 h-10 text-xs';

  if (src && (src.startsWith('http') || src.startsWith('data:image/'))) {
    return (
      <img
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        className={`${dim} rounded-full object-cover border border-[#2C2C3D] shrink-0 bg-[#1C1C26]`}
      />
    );
  }

  return (
    <div
      style={{ backgroundColor: color }}
      className={`${dim} rounded-full flex items-center justify-center font-bold text-white border border-white/10 shrink-0 select-none`}
    >
      {getInitials(name)}
    </div>
  );
};

export const CoinBadge: React.FC<{
  coin: string;
  color?: string;
  size?: 'sm' | 'md' | 'lg';
}> = ({ coin, color = '#AB9FF2', size = 'md' }) => {
  const dim =
    size === 'sm'
      ? 'w-9 h-9 text-[11px]'
      : size === 'lg'
        ? 'w-12 h-12 text-xs'
        : 'w-11 h-11 text-[11px]';

  const label = coin.replace('/USDT', '').replace('/USD', '').slice(0, 4).toUpperCase();
  const isBright = ['#14F195', '#F3BA2F', '#FBBF24', '#EAB308', '#F4B728'].includes(color.toUpperCase());

  return (
    <div
      style={{ backgroundColor: color }}
      className={`${dim} rounded-full flex items-center justify-center font-extrabold tracking-tight shrink-0 shadow-sm ${
        isBright ? 'text-[#0B0B0F]' : 'text-white'
      }`}
    >
      {label}
    </div>
  );
};
