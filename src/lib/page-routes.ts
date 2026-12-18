import { getCollection } from 'astro:content';

import { trainerRoute } from './trainers';

export const staticPageRoutes = Object.keys(
  import.meta.glob(['../pages/**/*.astro', '!../pages/**/_*', '!../pages/**/_*/**']),
)
  .filter(file => file !== '../pages/404.astro' && !/\[[^\]]+\]/.test(file))
  .map(file => {
    const stem = file.replace(/^\.\.\/pages\//, '').replace(/\.astro$/, '');
    const route = stem === 'index' ? '/' : `/${stem.replace(/\/index$/, '')}/`;

    return { file: file.replace('../pages/', './'), route };
  });

export async function canonicalPagePaths(): Promise<string[]> {
  const trainers = await getCollection('trainers');

  return [...staticPageRoutes.map(({ route }) => route), ...trainers.map(({ id }) => trainerRoute(id)), '/404/'];
}
