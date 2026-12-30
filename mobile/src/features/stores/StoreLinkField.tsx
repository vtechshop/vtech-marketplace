import React from 'react';
import { View } from 'react-native';
import { ProductPicker } from '../../components/ads/Pickers';
import { Input, Select } from '../../ui';
import { useStoreCollections } from './useStoreDesign';
import { LINK_KINDS, PAGE_OPTIONS, SECTION_LIMITS as L, emptyLink, type SectionLink, type StorePageKey } from './sectionCatalog';

/**
 * SaaS S6b/S6c. Where a button, banner or menu item leads — the website's
 * StoreLinkField.jsx. Always one of the store's own pages, chosen from a list
 * (there is nowhere to type an address); the server checks it again.
 *
 * `required`: a menu item must lead somewhere, so "No link" is not offered.
 */
export function StoreLinkField({
  link,
  onChange,
  nameOf = (id) => id,
  remember = () => {},
  required = false,
  testIDPrefix = 'field-link',
}: {
  link: SectionLink | null;
  onChange: (link: SectionLink | null) => void;
  nameOf?: (id: string) => string;
  remember?: (id: string, name: string) => void;
  required?: boolean;
  testIDPrefix?: string;
}) {
  const kinds = required ? LINK_KINDS.filter((entry) => entry.value) : LINK_KINDS;
  const kind = link?.kind ?? '';
  const collections = useStoreCollections({ enabled: kind === 'collection' });
  return (
    <View>
      <Select
        label="Link to"
        value={kind || (required ? '' : 'none')}
        options={kinds.map((entry) => ({ value: entry.value || 'none', label: entry.label }))}
        onChange={(next) => onChange(emptyLink(next === 'none' ? '' : (next as SectionLink['kind'])))}
        testID={`${testIDPrefix}-kind`}
      />
      {link?.kind === 'product' ? (
        <ProductPicker
          value={link.productId ? nameOf(link.productId) : ''}
          label="Product"
          channel="B2C"
          onChange={(id, product) => {
            if (id && product) remember(id, product.name);
            onChange({ kind: 'product', productId: id ?? '' });
          }}
          testID={`${testIDPrefix}-product`}
        />
      ) : null}
      {link?.kind === 'storeSearch' ? (
        <Input
          label="Search words"
          value={link.q}
          maxLength={L.searchTermMax}
          onChangeText={(q) => onChange({ kind: 'storeSearch', q })}
          hint="Opens your store’s search with these words."
          testID={`${testIDPrefix}-q`}
        />
      ) : null}
      {link?.kind === 'collection' ? (
        <Select
          label="Collection"
          value={link.collectionId}
          placeholder="Choose a collection"
          options={(collections.data ?? []).map((entry) => ({
            value: entry.id,
            label: entry.visible === false ? `${entry.title} (hidden)` : entry.title,
          }))}
          onChange={(collectionId) => onChange({ kind: 'collection', collectionId })}
          hint={collections.data?.length === 0 ? 'You have no collections yet. Make one under Collections.' : 'A hidden collection is left out of your page.'}
          testID={`${testIDPrefix}-collection`}
        />
      ) : null}
      {link?.kind === 'page' ? (
        <Select
          label="Page"
          value={link.page}
          options={PAGE_OPTIONS}
          onChange={(page) => onChange({ kind: 'page', page: page as StorePageKey })}
          hint="About shows once you write it; Contact shows your store’s contact details."
          testID={`${testIDPrefix}-page`}
        />
      ) : null}
    </View>
  );
}

export default StoreLinkField;
