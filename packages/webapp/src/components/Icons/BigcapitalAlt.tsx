// Evenbooks: upstream's alternate brand logo now renders the Evenbooks wordmark (name kept for import stability).
import { EvenbooksWordmark } from './EvenbooksWordmark';

interface BigcapitalAltProps extends React.SVGProps<SVGSVGElement> {}

export function BigcapitalAlt(props: BigcapitalAltProps) {
  return <EvenbooksWordmark width="214" height="37" {...props} />;
}
