# Authentic Economy Foundations

## Learning objectives

By the end of this module, learners should be able to distinguish identity, resolution, authentication, authorization, verification, execution, and settlement evidence.

## 1. The trust problem

Autonomous software can discover resources and invoke tools at machine speed. That creates a practical question: can an affected party determine what an agent was permitted to do, what it actually did, and which evidence supports that conclusion?

A trustworthy system needs more than a successful API response. It needs attributable intent, enforceable permission boundaries, and evidence that can be checked independently.

## 2. Keep the concepts separate

| Concept | Question answered | What it does not prove by itself |
|---|---|---|
| Identity | Which subject or resource is named? | That a claim about it is true |
| Resolution | Where is its representation? | Authenticity or quality |
| Authentication | Who or what presented a claim? | Permission to perform every action |
| Authorization | Which action is permitted, under what conditions? | That the action occurred |
| Verification | Does available evidence satisfy a policy? | Facts outside the evidence scope |
| Execution | What operation was performed? | That the intended outcome was achieved |
| Settlement | Was a payment or transfer recorded? | Delivery, quality, or fulfillment |

## 3. AuthiChain and AgentZ

AuthiChain is the trust and verification rail. AgentZ is the bounded execution and operations rail. Interoperability must preserve their separate authority.

The architecture should not depend on payments to provide value. Authorization and execution evidence remain useful even when payment adapters are absent.

## 4. Evidence discipline

A useful evidence record identifies the source, version, capture time, method, integrity digest, verifier, result, and limitations. A digest can detect a change relative to a known reference; it does not prove who authored the content or whether its claims are true.

## Knowledge check

1. Why is resolution not verification?
2. Why does successful authentication not grant unrestricted authorization?
3. What additional evidence is needed to distinguish payment settlement from fulfillment?
4. Why should a self-test be labeled separately from independent reproduction?

## Suggested exercise

Choose a public product identifier. Describe what resolution can establish, what an issuer attestation might claim, and which additional evidence would be needed to support a stronger authenticity conclusion. Do not infer physical quality from identifier syntax alone.
