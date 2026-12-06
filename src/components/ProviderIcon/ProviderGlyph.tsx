import googleLogo from '@/assets/provider-icons/google.svg?url&no-inline';
import googleMapsLogo from '@/assets/provider-icons/google-maps.svg?url&no-inline';
import youtubeLogo from '@/assets/provider-icons/youtube.svg?url&no-inline';
import openAiLightLogo from '@/assets/provider-icons/openai-light.svg?url&no-inline';
import openAiDarkLogo from '@/assets/provider-icons/openai-dark.svg?url&no-inline';
import claudeLogo from '@/assets/provider-icons/claude.svg?url&no-inline';
import perplexityLogo from '@/assets/provider-icons/perplexity.svg?url&no-inline';
import xLightLogo from '@/assets/provider-icons/x-light.svg?url&no-inline';
import xDarkLogo from '@/assets/provider-icons/x-dark.svg?url&no-inline';
import bingLogo from '@/assets/provider-icons/bing.svg?url&no-inline';
import duckDuckGoLogo from '@/assets/provider-icons/duckduckgo.svg?url&no-inline';
import geminiLogo from '@/assets/provider-icons/gemini.svg?url&no-inline';
import microsoftCopilotLogo from '@/assets/provider-icons/microsoft-copilot.svg?url&no-inline';
import grokLogo from '@/assets/provider-icons/grok.svg?url&no-inline';
import grokDarkLogo from '@/assets/provider-icons/grok-dark.svg?url&no-inline';
import deepSeekLogo from '@/assets/provider-icons/deepseek.svg?url&no-inline';
import twitchLogo from '@/assets/provider-icons/twitch.svg?url&no-inline';
import tiktokLightLogo from '@/assets/provider-icons/tiktok-light.svg?url&no-inline';
import tiktokDarkLogo from '@/assets/provider-icons/tiktok-dark.svg?url&no-inline';
import redditLogo from '@/assets/provider-icons/reddit.svg?url&no-inline';
import blueskyLogo from '@/assets/provider-icons/bluesky.svg?url&no-inline';
import threadsLogo from '@/assets/provider-icons/threads.svg?url&no-inline';
import threadsDarkLogo from '@/assets/provider-icons/threads-dark.svg?url&no-inline';
import instagramLogo from '@/assets/provider-icons/instagram.svg?url&no-inline';
import facebookLogo from '@/assets/provider-icons/facebook.svg?url&no-inline';
import linkedinLogo from '@/assets/provider-icons/linkedin.svg?url&no-inline';
import pinterestLogo from '@/assets/provider-icons/pinterest.svg?url&no-inline';
import mastodonLogo from '@/assets/provider-icons/mastodon.svg?url&no-inline';
import ebayLogo from '@/assets/provider-icons/ebay.svg?url&no-inline';
import aliExpressLogo from '@/assets/provider-icons/aliexpress.svg?url&no-inline';
import githubLightLogo from '@/assets/provider-icons/github-light.svg?url&no-inline';
import githubDarkLogo from '@/assets/provider-icons/github-dark.svg?url&no-inline';
import gitlabLogo from '@/assets/provider-icons/gitlab.svg?url&no-inline';
import stackOverflowLogo from '@/assets/provider-icons/stackoverflow.svg?url&no-inline';
import npmLogo from '@/assets/provider-icons/npm.svg?url&no-inline';
import huggingFaceLogo from '@/assets/provider-icons/hugging-face.svg?url&no-inline';
import sourcegraphLogo from '@/assets/provider-icons/sourcegraph.svg?url&no-inline';
import spotifyLogo from '@/assets/provider-icons/spotify.svg?url&no-inline';
import { WebStoreGlyph } from '@/components/results/ResultGlyph/WebStoreGlyph';
import type { SearchProviderIconAsset } from '@/utils/searchProviders';

type ThemeLogos = { light: string; dark: string };
type ProviderLogo = string | ThemeLogos | null;

// Yahoo has no entry in SVGL's provider-logo catalog, so it keeps the local Y! wordmark.
const logos: Record<SearchProviderIconAsset, ProviderLogo> = {
  google: googleLogo,
  'google-maps': googleMapsLogo,
  youtube: youtubeLogo,
  openai: { light: openAiLightLogo, dark: openAiDarkLogo },
  claude: claudeLogo,
  perplexity: perplexityLogo,
  x: { light: xLightLogo, dark: xDarkLogo },
  yahoo: null,
  bing: bingLogo,
  duckduckgo: duckDuckGoLogo,
  gemini: geminiLogo,
  'microsoft-copilot': microsoftCopilotLogo,
  grok: { light: grokLogo, dark: grokDarkLogo },
  deepseek: deepSeekLogo,
  twitch: twitchLogo,
  tiktok: { light: tiktokLightLogo, dark: tiktokDarkLogo },
  reddit: redditLogo,
  bluesky: blueskyLogo,
  threads: { light: threadsLogo, dark: threadsDarkLogo },
  instagram: instagramLogo,
  facebook: facebookLogo,
  linkedin: linkedinLogo,
  pinterest: pinterestLogo,
  mastodon: mastodonLogo,
  ebay: ebayLogo,
  aliexpress: aliExpressLogo,
  github: { light: githubLightLogo, dark: githubDarkLogo },
  gitlab: gitlabLogo,
  stackoverflow: stackOverflowLogo,
  npm: npmLogo,
  'hugging-face': huggingFaceLogo,
  sourcegraph: sourcegraphLogo,
  spotify: spotifyLogo,
  'chrome-web-store': null,
  fallback: null,
};

interface ProviderGlyphProps {
  id: SearchProviderIconAsset;
  label?: string;
}

function ProviderLogoImage({ src, className }: { src: string; className?: string }) {
  const resourcePath = src.replace(/^\/+/, '');

  return <img src={chrome.runtime.getURL(resourcePath)} className={className} alt="" draggable={false} />;
}

export function ProviderGlyph({ id, label }: ProviderGlyphProps) {
  if (id === 'chrome-web-store') {
    return <WebStoreGlyph />;
  }

  const logo = logos[id];

  if (typeof logo === 'string') {
    return <ProviderLogoImage src={logo} />;
  }

  if (logo) {
    return (
      <>
        <ProviderLogoImage src={logo.light} className="provider-logo-light" />
        <ProviderLogoImage src={logo.dark} className="provider-logo-dark" />
      </>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <text
        x="12"
        y="17.6"
        fill="var(--provider-accent)"
        fontFamily="Arial, Helvetica, sans-serif"
        fontSize="15.5"
        fontWeight="800"
        textAnchor="middle"
        letterSpacing="-1"
      >
        {id === 'yahoo'
          ? 'Y!'
          : (
              label
                ?.trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((word) => word[0])
                .join('') || '?'
            ).toUpperCase()}
      </text>
    </svg>
  );
}
