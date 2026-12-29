import { Input, Select } from '@/components/ui/Input';
import { ProductPicker } from '@/features/vendor/ProductPicker';
import { useStoreCollections } from '@/features/stores/useStoreDesign';
import { LINK_KINDS, PAGE_OPTIONS, SECTION_LIMITS as L, emptyLink } from '@/features/stores/sectionCatalog';

/**
 * SaaS S6b/S6c. Where a button, banner or menu item leads: always one of the
 * store's own pages, chosen from a list (there is nowhere to type an
 * address). The server checks the choice again and resolves it.
 *
 * `required`: a menu item must lead somewhere, so "No link" is not offered.
 */
export function StoreLinkField({ link, onChange, productNames = {}, rememberName = () => {}, required = false, testIdPrefix = 'field-link' }) {
  const kind = link?.kind ?? '';
  const kinds = required ? LINK_KINDS.filter((entry) => entry.value) : LINK_KINDS;
  const collections = useStoreCollections({ enabled: kind === 'collection' });
  const collectionOptions = [
    { value: '', label: 'Choose a collection' },
    ...(collections.data ?? []).map((entry) => ({
      value: entry.id,
      label: entry.visible === false ? `${entry.title} (hidden)` : entry.title,
    })),
  ];

  return (
    <div className="flex flex-col gap-3">
      <Select
        label="Link to"
        value={kind}
        onChange={(e) => onChange(emptyLink(e.target.value))}
        options={kinds}
        data-testid={`${testIdPrefix}-kind`}
      />
      {kind === 'product' && (
        <ProductPicker
          label="Product"
          channel="B2C"
          value={link.productId ? (productNames[link.productId]?.name ?? link.productId) : undefined}
          onChange={(id, product) => {
            rememberName(id, product);
            onChange({ kind: 'product', productId: id ?? '' });
          }}
        />
      )}
      {kind === 'storeSearch' && (
        <Input
          label="Search words"
          value={link.q}
          maxLength={L.searchTermMax}
          onChange={(e) => onChange({ kind: 'storeSearch', q: e.target.value })}
          hint="Opens your store’s search with these words."
          data-testid={`${testIdPrefix}-q`}
        />
      )}
      {kind === 'collection' && (
        <Select
          label="Collection"
          value={link.collectionId}
          onChange={(e) => onChange({ kind: 'collection', collectionId: e.target.value })}
          options={collectionOptions}
          hint={collections.data?.length === 0 ? 'You have no collections yet. Make one under Collections.' : 'A hidden collection is left out of your page.'}
          data-testid={`${testIdPrefix}-collection`}
        />
      )}
      {kind === 'page' && (
        <Select
          label="Page"
          value={link.page}
          onChange={(e) => onChange({ kind: 'page', page: e.target.value })}
          options={PAGE_OPTIONS}
          hint="About shows once you write it; Contact shows your store’s contact details."
          data-testid={`${testIdPrefix}-page`}
        />
      )}
    </div>
  );
}

export default StoreLinkField;
