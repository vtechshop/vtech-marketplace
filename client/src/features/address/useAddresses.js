import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as addressApi from './address.api';

/**
 * Address book data hooks.
 *
 * Every mutation invalidates the whole list rather than patching the cache by
 * hand. That is deliberate: a single change can move the default between two
 * addresses, and deleting the default promotes a successor the client did not
 * choose. Reconstructing that locally would duplicate server rules the UI is
 * not allowed to own — refetching is both simpler and correct.
 */

export const addressKeys = {
  all: ['addresses'],
};

export function useAddresses() {
  return useQuery({
    queryKey: addressKeys.all,
    queryFn: addressApi.listAddresses,
  });
}

function useInvalidateAddresses() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: addressKeys.all });
}

export function useCreateAddress() {
  const invalidate = useInvalidateAddresses();
  return useMutation({
    mutationFn: addressApi.createAddress,
    onSuccess: invalidate,
  });
}

export function useUpdateAddress() {
  const invalidate = useInvalidateAddresses();
  return useMutation({
    mutationFn: ({ addressId, payload }) => addressApi.updateAddress(addressId, payload),
    onSuccess: invalidate,
  });
}

export function useSetDefaultAddress() {
  const invalidate = useInvalidateAddresses();
  return useMutation({
    mutationFn: addressApi.setDefaultAddress,
    onSuccess: invalidate,
  });
}

export function useDeleteAddress() {
  const invalidate = useInvalidateAddresses();
  return useMutation({
    mutationFn: addressApi.deleteAddress,
    onSuccess: invalidate,
  });
}
