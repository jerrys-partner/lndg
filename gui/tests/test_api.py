"""API tests for chanpolicy / bulk / invoice expiry with LND stubbed out.

Heavy import-time dependencies of gui.views (trade, af, grpc stubs,
lndg.settings) are replaced with fakes before importing views, so no real
node, cert or macaroon is ever touched.
"""
import sys
import types
from unittest import mock

# ---- stub modules before gui.views import ----
_fake_settings = types.ModuleType('lndg.settings')
_fake_settings.LOGIN_REQUIRED = False
_fake_settings.LND_NETWORK = 'mainnet'
sys.modules.setdefault('lndg.settings', _fake_settings)
sys.modules['trade'] = types.SimpleNamespace(create_trade_details=lambda *a, **k: None)
sys.modules['af'] = types.ModuleType('af')


class _Msg:
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)


class _Stub:
    """Fake LND Lightning stub; tests flip class attrs to simulate failure."""
    fail_policy = False
    last_policy = None
    last_invoice = None

    def GetInfo(self, req):
        return types.SimpleNamespace(version='0.19.0-beta')

    def UpdateChannelPolicy(self, req):
        if _Stub.fail_policy:
            raise Exception('details = mock policy failure debug_error_string = x')
        _Stub.last_policy = req
        return types.SimpleNamespace()

    def AddInvoice(self, req):
        _Stub.last_invoice = req
        return types.SimpleNamespace(payment_request='lnbc-mock')


class _RouterStub:
    def UpdateChanStatus(self, req):
        return types.SimpleNamespace()


_ln = types.SimpleNamespace(
    PolicyUpdateRequest=_Msg, InboundFee=_Msg, GetInfoRequest=_Msg,
    Invoice=_Msg, ChannelPoint=_Msg)
_lnrpc = types.SimpleNamespace(LightningStub=lambda channel: _Stub())
_lnr = types.SimpleNamespace(UpdateChanStatusRequest=_Msg)
_lnrouter = types.SimpleNamespace(RouterStub=lambda channel: _RouterStub())

for _name, _mod in [
    ('gui.lnd_deps.lightning_pb2', _ln),
    ('gui.lnd_deps.lightning_pb2_grpc', _lnrpc),
    ('gui.lnd_deps.router_pb2', _lnr),
    ('gui.lnd_deps.router_pb2_grpc', _lnrouter),
    ('gui.lnd_deps.wtclient_pb2', types.SimpleNamespace()),
    ('gui.lnd_deps.wtclient_pb2_grpc', types.SimpleNamespace(
        WatchtowerClientStub=lambda c: None)),
    ('gui.lnd_deps.walletkit_pb2', types.SimpleNamespace()),
    ('gui.lnd_deps.walletkit_pb2_grpc', types.SimpleNamespace(
        WalletKitStub=lambda c: None)),
    ('gui.lnd_deps.lnd_connect', types.SimpleNamespace(
        lnd_connect=lambda: None, async_lnd_connect=lambda: None)),
]:
    sys.modules[_name] = _mod

from django.test import TestCase  # noqa: E402
from django.utils import timezone  # noqa: E402
from rest_framework.test import APIRequestFactory  # noqa: E402

from gui import views  # noqa: E402
from gui.models import Autofees, Channels  # noqa: E402
from gui.serializers import ChannelSerializer  # noqa: E402

factory = APIRequestFactory()


def make_channel(chan_id='111', alias='LOOP', fee_rate=2499):
    return Channels.objects.create(
        remote_pubkey='02' + 'ab' * 32, chan_id=chan_id,
        short_chan_id='880000x1x0', funding_txid='cd' * 32, output_index=0,
        capacity=10000000, local_balance=5000000, remote_balance=5000000,
        unsettled_balance=0, local_commit=0, local_chan_reserve=0,
        num_updates=1, initiator=True, alias=alias, total_sent=0,
        total_received=0, private=False, pending_outbound=0,
        pending_inbound=0, htlc_count=0, local_base_fee=1000,
        local_fee_rate=fee_rate, local_inbound_base_fee=0,
        local_inbound_fee_rate=0, local_disabled=False, local_cltv=40,
        local_min_htlc_msat=1000, local_max_htlc_msat=9000000000,
        remote_base_fee=1000, remote_fee_rate=100,
        remote_inbound_base_fee=0, remote_inbound_fee_rate=0,
        remote_disabled=False, remote_cltv=40, remote_min_htlc_msat=1000,
        remote_max_htlc_msat=9000000000, push_amt=0, close_address='',
        is_active=True, is_open=True, last_update=timezone.now(),
        auto_rebalance=False, ar_amt_target=300000, ar_in_target=90,
        ar_out_target=75, ar_max_cost=65, auto_fees=False, notes='')


def post(view, data):
    return view(factory.post('/api/', data, format='json'))


class ChanPolicyTests(TestCase):
    def setUp(self):
        _Stub.fail_policy = False
        _Stub.last_policy = None
        self.ch = make_channel()

    def test_fee_rate_success_persists_and_logs(self):
        res = post(views.chan_policy, {'chan_id': '111', 'fee_rate': 1499})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['fee_rate'], 1499)
        self.ch.refresh_from_db()
        self.assertEqual(self.ch.local_fee_rate, 1499)
        self.assertTrue(Autofees.objects.filter(
            chan_id='111', old_value=2499, new_value=1499).exists())

    def test_out_of_range_rejected_400(self):
        res = post(views.chan_policy, {'chan_id': '111', 'fee_rate': 999999})
        self.assertEqual(res.status_code, 400)
        self.ch.refresh_from_db()
        self.assertEqual(self.ch.local_fee_rate, 2499)

    def test_no_fields_rejected_400(self):
        res = post(views.chan_policy, {'chan_id': '111'})
        self.assertEqual(res.status_code, 400)

    def test_unknown_channel_404(self):
        res = post(views.chan_policy, {'chan_id': '999', 'fee_rate': 100})
        self.assertEqual(res.status_code, 404)

    def test_lnd_failure_502_and_not_persisted(self):
        _Stub.fail_policy = True
        res = post(views.chan_policy, {'chan_id': '111', 'fee_rate': 1499})
        self.assertEqual(res.status_code, 502)
        self.assertIn('mock policy failure', res.data['error'])
        self.ch.refresh_from_db()
        self.assertEqual(self.ch.local_fee_rate, 2499)

    def test_inbound_negative_range(self):
        res = post(views.chan_policy,
                   {'chan_id': '111', 'inbound_fee_rate': 500})
        self.assertEqual(res.status_code, 400)
        res = post(views.chan_policy,
                   {'chan_id': '111', 'inbound_fee_rate': -500})
        self.assertEqual(res.status_code, 200)


class BulkChanPolicyTests(TestCase):
    def setUp(self):
        _Stub.fail_policy = False
        make_channel('111', 'LOOP', 2499)
        make_channel('222', 'Strike', 2599)

    def test_bulk_partial_success_reported(self):
        res = post(views.chan_policy_bulk,
                   {'chan_ids': ['111', '999', '222'], 'fee_rate': 1000})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['succeeded'], 2)
        self.assertEqual(res.data['failed'], 1)
        failed = [r for r in res.data['results'] if not r['ok']]
        self.assertEqual(failed[0]['chan_id'], '999')
        self.assertEqual(Channels.objects.get(chan_id='111').local_fee_rate, 1000)
        self.assertEqual(Channels.objects.get(chan_id='222').local_fee_rate, 1000)

    def test_bulk_validation(self):
        res = post(views.chan_policy_bulk, {'chan_ids': [], 'fee_rate': 100})
        self.assertEqual(res.status_code, 400)


class InvoiceTests(TestCase):
    def test_default_expiry_72h(self):
        res = post(views.add_invoice, {'value': 1000})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(_Stub.last_invoice.expiry, 259200)
        self.assertEqual(res.data['expiry'], 259200)

    def test_custom_expiry_and_memo(self):
        res = post(views.add_invoice,
                   {'value': 0, 'expiry': 3600, 'memo': 'test'})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(_Stub.last_invoice.expiry, 3600)
        self.assertEqual(_Stub.last_invoice.memo, 'test')


class ChannelSerializerRangeTests(TestCase):
    def test_ar_ranges_validated(self):
        ch = make_channel()
        s = ChannelSerializer(ch, data={'ar_max_cost': 150}, partial=True)
        self.assertFalse(s.is_valid())
        s = ChannelSerializer(ch, data={'ar_out_target': 0}, partial=True)
        self.assertFalse(s.is_valid())
        s = ChannelSerializer(ch, data={'ar_max_cost': 65}, partial=True)
        self.assertTrue(s.is_valid(), s.errors)
