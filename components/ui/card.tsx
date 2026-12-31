/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import React from 'react';
import { clsx } from 'clsx';

interface CardProps {
  children: React.ReactNode;
  className?: string;
  hoverable?: boolean;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  onClick?: () => void;
}

export const Card: React.FC<CardProps> = ({
  children,
  className,
  hoverable = false,
  padding = 'md',
  onClick,
}) => {
  const baseStyles = clsx(
    // Resting state: 1px border + soft shadow (--card-shadow in app/globals.css).
    'bg-card text-card-foreground border border-border rounded-xl shadow-card transition-all duration-200',
    {
      // Hoverable cards lift slightly; no lift under reduced motion.
      'hover:shadow-card-hover hover:-translate-y-px motion-reduce:hover:translate-y-0 cursor-pointer': hoverable,
      'p-3': padding === 'sm',
      'p-4': padding === 'md',
      'p-6': padding === 'lg',
      'p-0': padding === 'none',
    },
    className
  );

  // #4489: a clickable div is mouse-only — when onClick is supplied the card
  // becomes a real keyboard target (Enter/Space activate, visible focus ring).
  return onClick ? (
    <div
      className={clsx(baseStyles, 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      {children}
    </div>
  ) : (
    <div className={baseStyles}>{children}</div>
  );
};

interface CardHeaderProps {
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}

export const CardHeader: React.FC<CardHeaderProps> = ({
  children,
  className,
  action,
}) => {
  return (
    <div
      className={clsx(
        'flex items-center justify-between border-b border-border pb-4 mb-4',
        className
      )}
    >
      {children}
      {action && <div>{action}</div>}
    </div>
  );
};

interface CardTitleProps {
  children: React.ReactNode;
  className?: string;
}

export const CardTitle: React.FC<CardTitleProps> = ({ children, className }) => {
  return (
    <h3
      className={clsx(
        'text-lg font-semibold text-foreground',
        className
      )}
    >
      {children}
    </h3>
  );
};

interface CardDescriptionProps {
  children: React.ReactNode;
  className?: string;
}

export const CardDescription: React.FC<CardDescriptionProps> = ({
  children,
  className,
}) => {
  return (
    <p className={clsx('text-sm text-muted-foreground mt-1', className)}>
      {children}
    </p>
  );
};

interface CardContentProps {
  children: React.ReactNode;
  className?: string;
}

export const CardContent: React.FC<CardContentProps> = ({
  children,
  className,
}) => {
  return <div className={clsx('', className)}>{children}</div>;
};

interface CardFooterProps {
  children: React.ReactNode;
  className?: string;
}

export const CardFooter: React.FC<CardFooterProps> = ({
  children,
  className,
}) => {
  return (
    <div
      className={clsx(
        'border-t border-border pt-4 mt-4',
        className
      )}
    >
      {children}
    </div>
  );
};

export default Card;
