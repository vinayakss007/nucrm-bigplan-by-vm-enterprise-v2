/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import dynamic from 'next/dynamic';

const options = { ssr: false } as const;

export const ResponsiveContainer = dynamic(
  () => import('recharts').then((m) => m.ResponsiveContainer), options
);
export const BarChart = dynamic(() => import('recharts').then((m) => m.BarChart), options);
export const Bar = dynamic(() => import('recharts').then((m) => m.Bar), options);
export const LineChart = dynamic(() => import('recharts').then((m) => m.LineChart), options);
export const Line = dynamic(() => import('recharts').then((m) => m.Line), options);
export const AreaChart = dynamic(() => import('recharts').then((m) => m.AreaChart), options);
export const Area = dynamic(() => import('recharts').then((m) => m.Area), options);
export const PieChart = dynamic(() => import('recharts').then((m) => m.PieChart), options);
export const Pie = dynamic(() => import('recharts').then((m) => m.Pie), options);
export const Cell = dynamic(() => import('recharts').then((m) => m.Cell), options);
export const XAxis = dynamic(() => import('recharts').then((m) => m.XAxis), options);
export const YAxis = dynamic(() => import('recharts').then((m) => m.YAxis), options);
export const CartesianGrid = dynamic(() => import('recharts').then((m) => m.CartesianGrid), options);
export const Tooltip = dynamic(() => import('recharts').then((m) => m.Tooltip), options);
export const Legend = dynamic(() => import('recharts').then((m) => m.Legend), options);
