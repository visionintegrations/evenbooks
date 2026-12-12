import intl from 'react-intl-universal';

export const getFooterLinks = (): Array<{ title: string; link: string }> => [
  {
    title: intl.get('blog'),
    link: 'https://github.com/visionintegrations/evenbooks/releases',
  },
  {
    title: intl.get('community'),
    link: 'https://discord.com/invite/c8nPBJafeb',
  },
  {
    title: intl.get('support'),
    link: 'https://discord.com/invite/c8nPBJafeb',
  },
  {
    title: intl.get('docs'),
    link: 'https://github.com/visionintegrations/evenbooks#readme',
  },
  {
    title: 'Evenbooks',
    link: 'https://github.com/visionintegrations/evenbooks',
  },
];
