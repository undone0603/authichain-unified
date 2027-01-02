"""Tests for the separately testable paid-review executor boundary."""
import time
import pytest
from agentz.core.paid_review_executor import (
    AMOUNT,CURRENCY,OFFER_VERSION,SERVICE_ID,DuplicatePaidReview,PaidReviewError,
    _claim_order,sign_job,validate_job,validate_public_https_url,
)
SECRET="test-only-paid-review-secret"
def make_job(**changes):
    now=int(time.time())
    job={"order_id":"order_test_0001","job_id":"job_test_000001","service_id":SERVICE_ID,"offer_version":OFFER_VERSION,"amount":AMOUNT,"currency":CURRENCY,"payment_status":"paid","scope_accepted":True,"issued_at":now,"expires_at":now+120,"mcp_endpoint":"https://mcp.example.com/mcp","a2a_agent_card_url":"https://agents.example.com/.well-known/agent-card.json"}
    job.update(changes); return job
def test_valid_signed_job():
    job=make_job(); assert validate_job(job,SECRET,sign_job(job,SECRET))==job
@pytest.mark.parametrize("changes",[{"amount":1},{"currency":"eur"},{"payment_status":"unpaid"},{"scope_accepted":False},{"service_id":"other"},{"offer_version":"latest"},{"mcp_endpoint":"http://mcp.example.com"},{"mcp_endpoint":"https://127.0.0.1/mcp"},{"mcp_endpoint":"https://mcp.example.com:8443/mcp"},{"mcp_endpoint":"https://mcp.example.com/mcp?token=x"}])
def test_invalid_terms_or_urls(changes):
    job=make_job(**changes)
    with pytest.raises(PaidReviewError): validate_job(job,SECRET,sign_job(job,SECRET))
def test_signature_tampering_rejected():
    job=make_job(); signature=sign_job(job,SECRET); job["amount"]=100
    with pytest.raises(PaidReviewError,match="signature"): validate_job(job,SECRET,signature)
@pytest.mark.parametrize("url",["http://example.com","https://localhost/mcp","https://127.0.0.1/mcp","https://192.168.1.1/mcp","https://example.com:444/mcp","https://user:pass@example.com/mcp","https://example.com/mcp#x"])
def test_public_url_policy(url):
    with pytest.raises(PaidReviewError): validate_public_https_url(url)
def test_expired_job_rejected():
    job=make_job(issued_at=100,expires_at=200)
    with pytest.raises(PaidReviewError): validate_job(job,SECRET,sign_job(job,SECRET),now=500)
def test_order_claim_is_single_use(tmp_path,monkeypatch):
    monkeypatch.setenv("AGENTZ_PAID_REVIEW_STATE_DB",str(tmp_path/"jobs.sqlite3"))
    monkeypatch.setenv("AGENTZ_PAID_REVIEW_EVIDENCE_DIR",str(tmp_path/"evidence"))
    assert _claim_order("order_test_0001").endswith("evidence")
    with pytest.raises(DuplicatePaidReview): _claim_order("order_test_0001")
