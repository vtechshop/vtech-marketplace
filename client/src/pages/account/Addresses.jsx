import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { AddressForm } from '@/features/address/AddressForm';
import {
  useAddresses,
  useCreateAddress,
  useUpdateAddress,
  useSetDefaultAddress,
  useDeleteAddress,
} from '@/features/address/useAddresses';

/**
 * Account → Delivery addresses.
 *
 * Every button here does real work against the API. The default badge, the
 * "Set as default" action and the promotion that happens when you delete the
 * default all reflect server state — the page never computes which address is
 * default, it renders what the server returned.
 */
export function Addresses() {
  useDocumentTitle('Delivery addresses');

  const { data, isPending, isError, error, refetch, isFetching } = useAddresses();
  const createAddress = useCreateAddress();
  const updateAddress = useUpdateAddress();
  const setDefault = useSetDefaultAddress();
  const removeAddress = useDeleteAddress();

  const [editing, setEditing] = useState(null); // null | 'new' | address
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [actionError, setActionError] = useState(null);

  const addresses = data?.addresses ?? [];
  const maxAllowed = data?.maxAllowed;
  const isFull = typeof maxAllowed === 'number' && addresses.length >= maxAllowed;

  const handleSubmit = async (payload) => {
    setActionError(null);
    if (editing === 'new') {
      await createAddress.mutateAsync(payload);
    } else {
      await updateAddress.mutateAsync({ addressId: editing.id, payload });
    }
    setEditing(null);
  };

  const handleSetDefault = async (addressId) => {
    setActionError(null);
    try {
      await setDefault.mutateAsync(addressId);
    } catch (mutationError) {
      setActionError(mutationError.message);
    }
  };

  const handleDelete = async () => {
    setActionError(null);
    try {
      await removeAddress.mutateAsync(confirmDelete.id);
      setConfirmDelete(null);
    } catch (mutationError) {
      setActionError(mutationError.message);
      setConfirmDelete(null);
    }
  };

  return (
    <Container className="flex flex-col gap-6">
      <section className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Delivery addresses</h1>
          <p className="mt-1 text-sm text-muted">
            Where your orders are sent. The default is preselected at checkout.
          </p>
        </div>
        <Button onClick={() => setEditing('new')} disabled={isFull}>
          Add address
        </Button>
      </section>

      {isFull && (
        <Alert tone="warning">
          You have reached the limit of {maxAllowed} saved addresses. Delete one to add another.
        </Alert>
      )}

      {actionError && <Alert tone="danger">{actionError}</Alert>}

      {isPending && (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Loading your addresses…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load your addresses">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()} isLoading={isFetching}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && addresses.length === 0 && (
        <EmptyState
          title="No addresses saved yet"
          description="Add a delivery address so checkout can be a single step."
          action={<Button onClick={() => setEditing('new')}>Add your first address</Button>}
        />
      )}

      {addresses.length > 0 && (
        <ul className="grid gap-4 md:grid-cols-2">
          {addresses.map((address) => (
            <li key={address.id}>
              <Card className="flex h-full flex-col">
                <Card.Body className="flex flex-1 flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-ink">
                      {address.label || address.recipientName}
                    </span>
                    <Badge>{address.type}</Badge>
                    {address.isDefault && <Badge tone="brand">Default</Badge>}
                  </div>

                  <address className="not-italic text-sm text-muted">
                    <span className="block text-ink">{address.recipientName}</span>
                    <span className="block">{address.singleLine}</span>
                    <span className="block">{address.country}</span>
                    <span className="mt-1 block">{address.recipientPhone}</span>
                  </address>
                </Card.Body>

                <Card.Footer className="flex flex-wrap justify-end gap-2">
                  {!address.isDefault && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleSetDefault(address.id)}
                      isLoading={setDefault.isPending && setDefault.variables === address.id}
                    >
                      Set as default
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={() => setEditing(address)}>
                    Edit
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(address)}>
                    Delete
                  </Button>
                </Card.Footer>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add a delivery address' : 'Edit address'}
        description={
          editing === 'new'
            ? 'Your first address becomes the default automatically.'
            : undefined
        }
        size="lg"
      >
        {editing !== null && (
          <AddressForm
            address={editing === 'new' ? null : editing}
            onSubmit={handleSubmit}
            onCancel={() => setEditing(null)}
            isSubmitting={createAddress.isPending || updateAddress.isPending}
          />
        )}
      </Modal>

      <ConfirmDialog
        open={confirmDelete !== null}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={handleDelete}
        title="Delete this address?"
        description={
          confirmDelete?.isDefault
            ? 'This is your default address. Another one will be made default in its place.'
            : 'It will be removed from your address book. Past orders keep the address they were shipped to.'
        }
        confirmLabel="Delete address"
        isLoading={removeAddress.isPending}
      />
    </Container>
  );
}

export default Addresses;
