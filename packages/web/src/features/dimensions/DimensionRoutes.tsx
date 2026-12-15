import { DimensionListPage } from './DimensionListPage';

/** `/classes` (Gear → Classes and locations) and `/locations`. */
export const ClassesPage = () => <DimensionListPage kind="class" />;
export const LocationsPage = () => <DimensionListPage kind="location" />;
